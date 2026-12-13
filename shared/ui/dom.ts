/* What a view's event handlers and lifecycle hooks do with the DOM: read the
 * control an event came from, focus a new field. No imports at runtime, so
 * any component may use it without pulling in the page bootstrap of
 * `util.ts` (and i18n behind it). */
import type m from "mithril";

/** The text of the field an `input` / `change` event came from. */
export const inputValue = (event: Event): string =>
	(event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)
		.value;

/** Whether the checkbox a `change` event came from is ticked. */
export const inputChecked = (event: Event): boolean =>
	(event.target as HTMLInputElement).checked;

/** Copy `text` to the clipboard, best effort: a browser without the
 * clipboard API or a denied permission fails silently. */
export const copyText = (text: string): void => {
	void navigator.clipboard?.writeText(text).catch(() => {});
};

/** `oncreate` hook: give a new text field the focus, with its text selected. */
export const focusAndSelect = ({ dom }: m.VnodeDOM): void => {
	const field = dom as HTMLInputElement;
	field.focus();
	field.select();
};
