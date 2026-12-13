/** @jsx m */
/*
 * Inspector list editors for the overlay widgets whose props are lists of
 * small objects: the channel rows on the chat-driven widgets, and the
 * row-lists on socials, credits, tasks, counter and spin wheel.
 *
 * `ListField` is the one build (a table of typed sub-fields + add/remove);
 * it mutates `props[key]` and reuses the editor's `.ov-channel-*` classes
 * (declared in overlay_editor.css) so every list looks the same.
 */

import { Icon } from "@ui/components/icons";
import type { MithrilJSXComponent } from "@ui/jsx";
import type { OverlayElement } from "@ui/overlay/element";
import { t } from "@ui/i18n";
import type { Vnode } from "mithril";
import m from "mithril";

export interface ListFieldColumn {
	/** The sub-field key on each row object. */
	key: string;
	/** The i18n label (rendered only as an aria-label; the row is one table). */
	label: string;
	type?: "text" | "number" | "bool";
}

/** A generic list-of-objects editor. `rows` is the current prop array; editing
 * a cell or adding/removing a row mutates `props[key]`. */
export const ListField = {
	view: (vnode: m.Vnode): Vnode => {
		// Mithril calls a component's `view` with the vnode — props live in attrs.
		// The prop key is named `propKey` because Mithril reserves `key` (it
		// becomes the diff key, never an attr); `label` is the i18n label for the
		// whole list and `addRow` the factory for a fresh empty row.
		const { element, mutate, propKey, label, columns, addRow, addLabel } =
			vnode.attrs as {
				element: OverlayElement;
				mutate: (fn: (el: OverlayElement) => void) => void;
				propKey: string;
				label: string;
				columns: ListFieldColumn[];
				addRow: () => Record<string, unknown>;
				addLabel: string;
			};
		const rows = (element.props[propKey] ?? []) as Array<
			Record<string, unknown>
		>;
		const set = (next: Array<Record<string, unknown>>): void =>
			mutate((el) => {
				el.props[propKey] = next;
			});
		const setCell = (i: number, colKey: string, value: unknown): void =>
			set(rows.map((r, j) => (j === i ? { ...r, [colKey]: value } : r)));

		const cell = (
			row: Record<string, unknown>,
			i: number,
			c: ListFieldColumn,
		) => {
			if (c.type === "number")
				return (
					<input
						class="ov-list-num"
						type="number"
						value={Number(row[c.key] ?? 0)}
						aria-label={c.label}
						oninput={(ev: Event) =>
							setCell(i, c.key, Number((ev.target as HTMLInputElement).value))
						}
					/>
				);
			if (c.type === "bool")
				return (
					<input
						class="ov-list-bool"
						type="checkbox"
						checked={row[c.key] === true}
						aria-label={c.label}
						onchange={(ev: Event) =>
							setCell(i, c.key, (ev.target as HTMLInputElement).checked)
						}
					/>
				);
			return (
				<input
					value={String(row[c.key] ?? "")}
					aria-label={c.label}
					oninput={(ev: Event) =>
						setCell(i, c.key, (ev.target as HTMLInputElement).value)
					}
				/>
			);
		};

		return (
			<div class="ov-field">
				<span class="ov-lbl">{label}</span>
				<div class="ov-channels">
					{rows.length === 0 ? (
						<div class="ov-channels-empty">{t("overlay.no_rows")}</div>
					) : (
						rows.map((row, i) => (
							<div class="ov-list-row" key={i}>
								{columns.map((c) =>
									m("span", { key: c.key, class: "ov-list-cell" }, [
										cell(row, i, c),
									]),
								)}
								<button
									class="ov-channel-remove"
									type="button"
									aria-label={t("overlay.remove_row")}
									onclick={() => set(rows.filter((_, j) => j !== i))}
								>
									<Icon name="close" class="role-icon" />
								</button>
							</div>
						))
					)}
					<button
						class="ov-channel-add"
						type="button"
						onclick={() => set([...rows, addRow()])}
					>
						+ {addLabel}
					</button>
				</div>
			</div>
		);
	},
} as unknown as MithrilJSXComponent<{
	element: OverlayElement;
	mutate: (fn: (el: OverlayElement) => void) => void;
	propKey: string;
	label: string;
	columns: ListFieldColumn[];
	addRow: () => Record<string, unknown>;
	addLabel: string;
}>;
