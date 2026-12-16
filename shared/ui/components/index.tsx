/* Shared building blocks for Mithril JSX views — one file per concern under
 * components/, re-exported here so pages and modules import from one place.
 * See shared/ui/README.md for the catalogue. */
export type { Child } from "@shared/ui/util";
export {
	Badge,
	type BadgeKind,
	ConnectionBadge,
} from "@shared/ui/components/badge";
export {
	Actions,
	Button,
	IconButton,
	IconLink,
} from "@shared/ui/components/button";
export { Card, type CardProps } from "@shared/ui/components/card";
export {
	type ConfirmOptions,
	confirmDialog,
} from "@shared/ui/components/confirm";
export { DefinitionList, WidgetTable } from "@shared/ui/components/data";
export {
	DynamicForm,
	type DynamicFormAttrs,
	type FieldOption,
	type FieldSchema,
	type FieldType,
	type FormFieldSchema,
	type FormSchema,
	type GroupSchema,
	getPath,
	resolve,
	setPath,
	type Translate,
} from "@shared/ui/components/dynamic_form";
export { EmptyState } from "@shared/ui/components/empty_state";
export {
	type BoundProps,
	Break,
	Checkbox,
	CheckField,
	Field,
	FieldGroup,
	Form,
	Input,
	type KeysOf,
	NumberField,
	numberAttrs,
	Options,
	Select,
} from "@shared/ui/components/form";
export {
	type ChartSample,
	type ChartSeries,
	LineChart,
} from "@shared/ui/components/linechart";
export {
	LoginForm,
	type LoginFormAttrs,
	type LoginFormState,
} from "@shared/ui/components/login_form";
export { Modal } from "@shared/ui/components/modal";
export { Footer, Page, TitleWithBack } from "@shared/ui/components/page";
export {
	SanChart,
	type SankeyLinkInput,
	type SankeyNodeInput,
} from "@shared/ui/components/sanchart";
export { Sparkline } from "@shared/ui/components/sparkline";
export {
	RowActions,
	Table,
	type TableColumn,
} from "@shared/ui/components/table";
export { Toast, type ToastSlot, useToast } from "@shared/ui/components/toast";
export { Toolbar } from "@shared/ui/components/toolbar";
