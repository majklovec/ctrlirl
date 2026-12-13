/** @jsx m */
/* The "add widget" form, split out of dashboard_add.tsx: the type select
 * (grouped per device, plus the independent types) and the picked type's
 * config fields, with the Add button and the save indicator. The state and
 * the save live in dashboard_add_store.ts. */
import { Button, Field, Input } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import {
	configFieldName,
	visibleWidgetConfigFields,
} from "../../../../shared/contracts/wire";
import {
	onTypeChange,
	optionValue,
	selectedValue,
	state,
	submit,
	typeGroups,
} from "./dashboard_add_store";
import { saveIndicator } from "./dashboard_save";
import { typeLabel } from "./dashboard_widgets";
import { configSelectField } from "./widget_config_select";
import { widgetModule } from "./widget_registry";

export function dashboardAddForm(): m.Vnode {
	const type = state.type;
	const groups = typeGroups();
	return (
		<div class="dash-add-page">
			{[
				<h2 class="dash-add-heading">{t("dash.add_widget")}</h2>,
				<form
					class="dash-add-form"
					onsubmit={(e: Event) => {
						e.preventDefault();
						void submit();
					}}
				>
					{[
						<Field
							key="type"
							label={t("dash.widget_type")}
							control={
								<select
									value={selectedValue()}
									onchange={(e: Event) => onTypeChange(inputValue(e))}
								>
									{[
										<option key="choose" value="">
											{t("dash.widget_choose")}
										</option>,
										...groups.map((g) => (
											<optgroup key={g.label} label={g.label}>
												{g.types.map((ty) => (
													<option
														key={optionValue(g.device, ty)}
														value={optionValue(g.device, ty)}
													>
														{typeLabel(ty)}
													</option>
												))}
											</optgroup>
										)),
									]}
								</select>
							}
						/>,
						...(type
							? visibleWidgetConfigFields(
									widgetModule(type)?.configFields ?? [],
								).map((f) => {
									const name = configFieldName(f);
									return typeof f !== "string" && f.type === "select" ? (
										<Field
											key={name}
											label={t(`dash.widget_${name}`)}
											control={
												<select
													value={
														configSelectField(
															f,
															widgetModule(type),
															state.config[name] ?? "",
														).value
													}
													onchange={(e: Event) => {
														state.config[name] = (
															e.target as HTMLSelectElement
														).value;
													}}
												>
													{
														configSelectField(
															f,
															widgetModule(type),
															state.config[name] ?? "",
														).options
													}
												</select>
											}
										/>
									) : (
										<Field
											key={name}
											label={t(`dash.widget_${name}`)}
											control={
												<Input
													target={state.config}
													prop={name}
													type="text"
													placeholder={t(`dash.widget_${name}`)}
												/>
											}
										/>
									);
								})
							: []),
						<div key="actions" class="dash-config-actions dash-add-actions">
							{[
								<Button
									label={t("dash.add")}
									type="submit"
									disabled={!state.type || state.saveState === "saving"}
								/>,
								saveIndicator(state.saveState),
							]}
						</div>,
					]}
				</form>,
			]}
		</div>
	);
}
