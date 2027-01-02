// cspell:ignore puppeteer Puppeteer chromium Chromium bergamot Bergamot offscreen webworker cdp vitest e2e E2E MiB

import type { ElementHandle } from 'puppeteer';

const hoverElement = async (element: ElementHandle<Element>) => {
	await element.evaluate((node) => {
		node.dispatchEvent(
			new MouseEvent('mouseover', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
		node.dispatchEvent(
			new MouseEvent('mousemove', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
	});
	// Let React process the hover and update the menu cursor
	await new Promise((resolve) => setTimeout(resolve, 50));
};

/**
 * Clicks an element as a user would, with a DOM click fallback for elements
 * that Puppeteer refuses to click (for example popper-positioned menu items
 * marked as escaped/hidden in headless Chrome).
 */
export const clickElement = async (
	handle: ElementHandle<Node>,
	description: string,
) => {
	const element = handle as ElementHandle<Element>;

	try {
		await element.evaluate((node) => {
			node.scrollIntoView({ block: 'center', inline: 'center' });
		});
		await element.click();
		return;
	} catch (error) {
		const diagnostics = await element.evaluate((node) => {
			const rect = node.getBoundingClientRect();
			const style = window.getComputedStyle(node);
			const popup = node.closest('.Popup');
			const list = node.closest('.Select-List');

			return {
				connected: node.isConnected,
				rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
				visibility: style.visibility,
				display: style.display,
				popupClassName: popup?.className ?? null,
				popupAttributes: popup
					? Array.from(popup.attributes).map(
							(attribute) => `${attribute.name}=${attribute.value}`,
						)
					: [],
				listClassName: list?.className ?? null,
			};
		});

		console.warn(
			`Pointer click failed for ${description}: ${String(error)}\n` +
				`Element diagnostics: ${JSON.stringify(diagnostics)}\n` +
				'Falling back to DOM click.',
		);

		// Hover first: menu-like controls pick the item under the cursor
		await hoverElement(element);
		await element.evaluate((node) => {
			(node as HTMLElement).click();
		});
	}
};
