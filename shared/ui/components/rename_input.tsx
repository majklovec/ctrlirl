/** @jsx m */
import m from "mithril";
import { focusAndSelect, inputValue } from "@shared/ui/dom";
import type { MithrilJSXComponent } from "../jsx";
import type { BoundProps } from "@shared/ui/components/form";

/** The text field a list row turns into while it is renamed, bound to the
 * string `target[prop]`. It takes the focus with its text selected. Enter
 * leaves the field, leaving the field calls `onCommit`, Escape `onCancel`.
 *
 * Chromium fires `blur` when a focused field is removed, so `onCommit` also
 * runs after `onCancel` has closed the row: a cancel that must not save has
 * to tell that apart in `onCommit`. */
export const RenameInput = {
	view: ({ attrs: { target, prop, onCommit, onCancel, ...rest } }) => {
		const state = target as Record<string, unknown>;
		return (
			<input
				{...rest}
				value={state[prop] as string}
				oninput={(e: Event) => {
					state[prop] = inputValue(e);
				}}
				onkeydown={(e: KeyboardEvent) => {
					if (e.key === "Enter") (e.target as HTMLInputElement).blur();
					if (e.key === "Escape") onCancel();
				}}
				onblur={onCommit}
				oncreate={focusAndSelect}
			/>
		);
	},
} as MithrilJSXComponent<
	BoundProps & { onCommit: () => void; onCancel: () => void } & m.Attributes
>;
