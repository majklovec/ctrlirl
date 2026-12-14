/*
 * Preview widget — config parameters, shared by the backend hub declaration
 * and the frontend widget (they must declare the same fields: the server
 * validates a widget's config against this list). Pure: no package imports.
 */
import type { WidgetConfigField } from "../../../../../shared/contracts/wire";

/** The widget's single config field: the project channel to preview as a
 * `<platform>:<channel>` spec. The options are dynamic — the module's
 * `configSelectOptions` fills them from the project's channel definitions
 * (the `project.channels` feed frames). */
export const PREVIEW_CONFIG_FIELDS: readonly WidgetConfigField[] = [
	{ name: "channel", type: "select", options: [] },
] as const;

/** The channel field's name. */
export const PREVIEW_CHANNEL_FIELD = "channel";
