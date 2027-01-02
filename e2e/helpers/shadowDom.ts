// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { CDPSession, Page } from 'puppeteer';

import { waitFor } from './wait';

export type DomNodeDescriptor = {
	nodeId: number;
	backendNodeId: number;
	tagName: string;
	attributes: Record<string, string>;
	shadowRootType?: string;
	hasClosedShadowRoot: boolean;
};

type CdpDomNode = {
	nodeId: number;
	backendNodeId: number;
	nodeType: number;
	nodeName: string;
	localName?: string;
	attributes?: string[];
	shadowRootType?: string;
	children?: CdpDomNode[];
	shadowRoots?: CdpDomNode[];
	contentDocument?: CdpDomNode;
};

type CdpSessionLike = {
	send(method: string, params?: Record<string, unknown>): Promise<unknown>;
};

type FlattenedNode = {
	node: CdpDomNode;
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
	node: CdpDomNode,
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
			this.sessionPromise = this.page.createCDPSession();
		}
		return this.sessionPromise;
	}

	private async getClient(): Promise<CdpSessionLike> {
		return (await this.getSession()) as unknown as CdpSessionLike;
	}

	private async loadNodes(): Promise<DomNodeDescriptor[]> {
		const client = await this.getClient();
		await client.send('DOM.enable');
		const documentResult = (await client.send('DOM.getDocument', {
			depth: -1,
			pierce: true,
		})) as { root: CdpDomNode };

		return flattenNodes(documentResult.root).map(toDescriptor);
	}

	public async findNodes(
		predicate: (node: DomNodeDescriptor) => boolean,
	): Promise<DomNodeDescriptor[]> {
		const nodes = await this.loadNodes();
		return nodes.filter(predicate);
	}

	public waitForNode(
		predicate: (node: DomNodeDescriptor) => boolean,
		options: {
			timeout: number;
			description: string;
			interval?: number;
			onTimeout?: () => string | Promise<string>;
		},
	): Promise<DomNodeDescriptor> {
		return waitFor(
			async () => (await this.findNodes(predicate))[0] ?? null,
			options,
		);
	}

	public async getTextContent(node: DomNodeDescriptor): Promise<string> {
		const client = await this.getClient();
		const resolved = (await client.send('DOM.resolveNode', {
			backendNodeId: node.backendNodeId,
		})) as { object?: { objectId?: string } };

		const objectId = resolved.object?.objectId;
		if (!objectId) {
			throw new Error(`Failed to resolve <${node.tagName}> node`);
		}

		const callResult = (await client.send('Runtime.callFunctionOn', {
			objectId,
			functionDeclaration: 'function () { return this.textContent ?? ""; }',
			returnByValue: true,
		})) as { result?: { value?: unknown } };

		return typeof callResult.result?.value === 'string'
			? callResult.result.value
			: '';
	}

	public async getOuterHTML(node: DomNodeDescriptor): Promise<string> {
		const client = await this.getClient();
		const result = (await client.send('DOM.getOuterHTML', {
			backendNodeId: node.backendNodeId,
		})) as { outerHTML?: string };
		return result.outerHTML ?? '';
	}

	public async getCenter(
		node: DomNodeDescriptor,
	): Promise<{ x: number; y: number }> {
		const client = await this.getClient();
		const boxResult = (await client.send('DOM.getBoxModel', {
			backendNodeId: node.backendNodeId,
		})) as { model?: { content?: number[] } };

		const quad = boxResult.model?.content;
		if (!quad || quad.length < 8) {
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
