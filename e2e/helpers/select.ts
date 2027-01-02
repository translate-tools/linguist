// cspell:ignore puppeteer Puppeteer chromium Chromium e2e E2E vitest

import type { JSHandle, Page } from 'puppeteer';
import { vi } from 'vitest';

import { clickElement } from './click';

// Select widgets keep menus of closed selects mounted in the DOM too (hidden),
// and several selects on one page may have identical option lists (e.g. the
// "from"/"to" language selects), so option lookup is scoped to the list of the
// opened select, which react-elegant-ui marks with the `Select-List_visible`
// class on its menu.

const findMenuOption = (page: Page, label: string) =>
	page.evaluateHandle(
		(optionLabel: string) => {
			const isInOpenMenu = (element: Element) =>
				element.closest('.Select-List_visible') !== null;

			return (
				Array.from(document.querySelectorAll('[role="option"]')).find(
					(element) =>
						(element.textContent ?? '').trim() === optionLabel &&
						isInOpenMenu(element),
				) ?? null
			);
		},
		label,
	);

const hasOpenMenuOption = (page: Page, label: string) =>
	page.evaluate(
		(optionLabel: string) => {
			const isInOpenMenu = (element: Element) =>
				element.closest('.Select-List_visible') !== null;

			return Array.from(document.querySelectorAll('[role="option"]')).some(
				(element) =>
					(element.textContent ?? '').trim() === optionLabel &&
					isInOpenMenu(element),
			);
		},
		label,
	);

const clickLiveMenuOption = async (page: Page, label: string) => {
	await page.evaluate((optionLabel: string) => {
		const isInOpenMenu = (element: Element) =>
			element.closest('.Select-List_visible') !== null;

		const liveOption = Array.from(
			document.querySelectorAll('[role="option"]'),
		).find(
			(element) =>
				(element.textContent ?? '').trim() === optionLabel &&
				isInOpenMenu(element),
		);
		if (!liveOption) {
			throw new Error(`Option "${optionLabel}" is not present in the open menu`);
		}

		// Menu picks the item under cursor, so hover it first
		liveOption.dispatchEvent(
			new MouseEvent('mouseover', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
		liveOption.dispatchEvent(
			new MouseEvent('mousemove', {
				bubbles: true,
				cancelable: true,
				view: window,
			}),
		);
	}, label);

	// Let React process the hover and update the menu cursor
	await new Promise((resolve) => setTimeout(resolve, 50));

	await page.evaluate((optionLabel: string) => {
		const isInOpenMenu = (element: Element) =>
			element.closest('.Select-List_visible') !== null;

		const liveOption = Array.from(
			document.querySelectorAll('[role="option"]'),
		).find(
			(element) =>
				(element.textContent ?? '').trim() === optionLabel &&
				isInOpenMenu(element),
		);
		if (!liveOption) {
			throw new Error(`Option "${optionLabel}" is not present in the open menu`);
		}
		(liveOption as HTMLElement).click();
	}, label);
};

export type SelectOptionOptions = {
	/** Human-readable name of the select, used in diagnostics */
	description: string;
	/** Option label to choose */
	label: string;
	/** Returns a fresh handle to the select trigger (found by the real widget) */
	findTrigger: () => Promise<JSHandle>;
	/** Reads the currently displayed value of the select */
	readValue: () => Promise<string>;
};

/**
 * Opens a react-elegant-ui Select control via its trigger, picks an option and
 * verifies the widget displays the chosen label. Retries with a live DOM lookup
 * when a pointer click on a popper-hidden option did not take effect.
 */
export const selectOption = async (
	page: Page,
	{ description, label, findTrigger, readValue }: SelectOptionOptions,
) => {
	const isExpanded = async () => {
		const trigger = (await findTrigger()).asElement();
		if (trigger === null) return false;
		return trigger.evaluate(
			(element) => element.getAttribute('aria-expanded') === 'true',
		);
	};

	// A real press toggles the menu (the widget uses pressable pointer events,
	// synthetic DOM clicks are ignored). If the press does not register — e.g.
	// the widget is clipped or covered in the popup — fall back to the keyboard
	// path: ArrowDown on the focused trigger sets the opened state.
	const openSelect = async () => {
		for (let attempt = 0; attempt < 3; attempt++) {
			if (await isExpanded()) return;

			const trigger = (await findTrigger()).asElement();
			if (trigger === null) {
				throw new Error(`Could not find the "${description}" select trigger.`);
			}

			await clickElement(trigger, `"${description}" select trigger`);
			try {
				await vi.waitUntil(isExpanded, { timeout: 1_000, interval: 50 });
				return;
			} catch {
				// Press did not open the menu, try the keyboard path
			}

			const freshTrigger = (await findTrigger()).asElement();
			if (freshTrigger !== null) {
				await freshTrigger.focus();
				await page.keyboard.press('ArrowDown');
				try {
					await vi.waitUntil(isExpanded, { timeout: 1_000, interval: 50 });
					return;
				} catch {
					// Retry
				}
			}
		}

		throw new Error(`Select "${description}" did not open its menu.`);
	};

	const waitForOption = () =>
		vi.waitUntil(
			async () => {
				const option = (await findMenuOption(page, label)).asElement();
				return option ?? undefined;
			},
			{ timeout: 10_000, interval: 100 },
		);

	await openSelect();
	const option = await waitForOption();
	await clickElement(option, `"${label}" option`);

	try {
		await vi.waitUntil(async () => (await readValue()) === label, {
			timeout: 5_000,
			interval: 100,
		});
	} catch (error) {
		console.warn(
			`Selecting option "${label}" in "${description}" did not change the value ` +
				`(${String(error)}); retrying with a live DOM lookup.`,
		);

		if (!(await hasOpenMenuOption(page, label))) {
			await openSelect();
			await waitForOption();
		}

		await clickLiveMenuOption(page, label);
		await vi.waitUntil(async () => (await readValue()) === label, {
			timeout: 10_000,
			interval: 100,
		});
	}
};
