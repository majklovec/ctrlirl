/** @jsx m */
import m from "mithril";
import type { MithrilJSXComponent } from "../jsx";
import type { Child } from "@shared/ui/util";

export interface CardProps {
	/** Bare <h2> title. Use `headActions` for the title-plus-actions row. */
	title?: Child;
	/** Leading pictogram before the title (e.g. the module's icon.svg). */
	icon?: Child;
	/** Actions on the right of the title row (.card-head). */
	headActions?: m.Children;
	/** Extra class(es) on the <section.card> root (module-scoped styling). */
	class?: string;
}

export const Card = {
	view: ({ attrs: { title, icon, headActions, class: extra }, children }) => {
		const head =
			title === undefined ? null : (
				<h2>
					{icon === undefined ? null : (
						<span class="card-title-icon">{icon}</span>
					)}
					{title}
				</h2>
			);
		return (
			<section class={extra === undefined ? "card" : `card ${extra}`}>
				{[
					headActions === undefined ? (
						head
					) : (
						<div class="card-head">
							{head ?? <h2 />}
							<div class="actions">{headActions}</div>
						</div>
					),
					children, // nested arrays are flattened by mithril
				]}
			</section>
		);
	},
} as MithrilJSXComponent<CardProps>;
