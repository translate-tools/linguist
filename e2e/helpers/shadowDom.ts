// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB devtools Protocol

import type { Protocol } from 'devtools-protocol';
import type { CDPSession, Page } from 'puppeteer';

export type DomNodeDescriptor = {
	nodeId: number;
	backendNodeId: number;
	tagName: string;
	attributes: Record<string, string>;
	shadowRootType?: string;
	hasClosedShadowRoot: boolean;
};

type FlattenedNode = {
	node: Protocol.DOM.Node;
	hasClosedShadowRoot: boolean;
};

const attributesToRecord = (attributes?: string[]): Record<string, string> => {
	const record: Record<string, string> = {};
	if (!attributes) return record;

	for (let index = 0; index + 1 < attributes.length; index += 2) {
		const name = attributes[index];
		const value = attributes[index + 1];
		if (name !== undefined && value !== undefined) {
			record[name] = value;
		}
	}
	return record;
};

const flattenNodes = (
	node: Protocol.DOM.Node,
	result: FlattenedNode[] = [],
): FlattenedNode[] => {
	result.push({
		node,
		hasClosedShadowRoot: (node.shadowRoots ?? []).some(
			(shadowRoot) => shadowRoot.shadowRootType === 'closed',
		),
	});

	for (const child of node.children ?? []) {
		flattenNodes(child, result);
	}
	for (const shadowRoot of node.shadowRoots ?? []) {
		flattenNodes(shadowRoot, result);
	}
	if (node.contentDocument) {
		flattenNodes(node.contentDocument, result);
	}

	return result;
};

const toDescriptor = ({
	node,
	hasClosedShadowRoot,
}: FlattenedNode): DomNodeDescriptor => ({
	nodeId: node.nodeId,
	backendNodeId: node.backendNodeId,
	tagName: (node.localName ?? node.nodeName).toLowerCase(),
	attributes: attributesToRecord(node.attributes),
	shadowRootType: node.shadowRootType,
	hasClosedShadowRoot,
});

/**
 * Queries and interacts with page DOM through CDP so elements inside closed
 * shadow roots (used by the extension content script) are accessible.
 */
export class PageDomProbe {
	private sessionPromise: Promise<CDPSession> | null = null;

	constructor(private readonly page: Page) {}

	private getSession(): Promise<CDPSession> {
		if (this.sessionPromise === null) {
			this.sessionPromise = (async () => {
				const session = await this.page.createCDPSession();
				await session.send('DOM.enable');
				return session;
			})();
		}
		return this.sessionPromise;
	}

	private async loadNodes(): Promise<DomNodeDescriptor[]> {
		const session = await this.getSession();
		const documentResult = await session.send('DOM.getDocument', {
			depth: -1,
			pierce: true,
		});

		return flattenNodes(documentResult.root).map(toDescriptor);
	}

	public async findNodes(
		predicate: (node: DomNodeDescriptor) => boolean,
	): Promise<DomNodeDescriptor[]> {
		const nodes = await this.loadNodes();
		return nodes.filter(predicate);
	}

	public async getTextContent(node: DomNodeDescriptor): Promise<string> {
		const session = await this.getSession();
		const resolved = await session.send('DOM.resolveNode', {
			backendNodeId: node.backendNodeId,
		});

		const objectId = resolved.object?.objectId;
		if (objectId === undefined) {
			throw new Error(`Failed to resolve <${node.tagName}> node`);
		}

		const callResult = await session.send('Runtime.callFunctionOn', {
			objectId,
			functionDeclaration: 'function () { return this.textContent ?? ""; }',
			returnByValue: true,
		});

		return typeof callResult.result.value === 'string'
			? callResult.result.value
			: '';
	}

	public async getOuterHTML(node: DomNodeDescriptor): Promise<string> {
		const session = await this.getSession();
		const result = await session.send('DOM.getOuterHTML', {
			backendNodeId: node.backendNodeId,
		});
		return result.outerHTML;
	}

	public async getCenter(
		node: DomNodeDescriptor,
	): Promise<{ x: number; y: number }> {
		const session = await this.getSession();
		const boxResult = await session.send('DOM.getBoxModel', {
			backendNodeId: node.backendNodeId,
		});

		const quad = boxResult.model.content;
		if (quad.length < 8) {
			throw new Error(`Node <${node.tagName}> has no layout box`);
		}

		const xs = [quad[0], quad[2], quad[4], quad[6]];
		const ys = [quad[1], quad[3], quad[5], quad[7]];
		return {
			x: (xs[0] + xs[1] + xs[2] + xs[3]) / 4,
			y: (ys[0] + ys[1] + ys[2] + ys[3]) / 4,
		};
	}

	public async clickNode(page: Page, node: DomNodeDescriptor): Promise<void> {
		const center = await this.getCenter(node);
		await page.mouse.move(center.x, center.y);
		await page.mouse.click(center.x, center.y);
	}

	public async dispose(): Promise<void> {
		if (this.sessionPromise === null) return;

		try {
			const session = await this.sessionPromise;
			await session.detach();
		} catch {
			// Session may already be closed with the page/browser
		}
		this.sessionPromise = null;
	}
}
