/*
 * Assets manager: the control server's file storage. A lazy folder tree on
 * the left (children load on first expand, single root), the files of the
 * selected folder on the right. Files and folders upload (button or
 * drag-and-drop of browser files) and rename; folders and files move by
 * dragging onto a tree node (or the file panel) and are deleted by dragging
 * them onto the trash icon in the files toolbar. The tree is keyboard
 * navigable (arrows + Enter); file rows carry per-row actions.
 *
 * The views live beside this page: assets_tree_view.tsx (the tree),
 * assets_files.tsx (the files panel), modals.tsx (trash zone and dialogs);
 * the drag-and-drop wiring they share is assets_dnd.ts. The page owns the
 * toast slot and hands it to the tree for the refused-drop notice.
 */
import { Card, Page, Toast, useToast } from "@ui/components/";
import { t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import { ServerNav } from "../../../shell/nav";
import { onProjectChanged } from "../../../shell/project_select";
import { filesPanel } from "./assets_files";
import { feedback, init, state } from "./assets_store";
import { folderTree } from "./assets_tree_view";
import { modalView, trashZone } from "./modals";

const toast = useToast();

const assetsPage: m.Component = {
	oncreate() {
		// Route store-level failures to the page toast.
		feedback.onError = (message) => toast.show(message);
		void init();
	},
	view: () => (
		<Page nav={<ServerNav active="assets" />}>
			<div class="asset-layout">
				<Card class="asset-tree-card" title={t("assets.title")}>
					{state.ready ? (
						folderTree(toast)
					) : (
						<p class="muted">{t("mgmt.loading")}</p>
					)}
				</Card>
				{filesPanel()}
			</div>
			{trashZone()}
			{modalView()}
			<Toast message={toast.message} />
		</Page>
	),
};

// Rescope to the newly selected project when the shell selector changes it.
onProjectChanged(() => {
	void init();
});

void mountPage(() => t("assets.title"), assetsPage);
