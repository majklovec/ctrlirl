/*
 * The statistics page module: persistent viewer / chatter / message
 * statistics for streamed channels. Provides nothing to other pages; all
 * data lives in the core stats tables (migration 0016) and is served by
 * this page's read API.
 */
import { Elysia } from "elysia";
import type { PageModule, PageServices } from "../../core/contracts";
import { WIDGET_HUB_TOPIC } from "../../core/runtime";
import { StatsRecorder } from "../../core/stats/recorder";
import { mountStatisticsRoutes } from "./backend/routes";
import { createStatisticsStore } from "./backend/store";
import menu from "./frontend/menu";

const routes = new Elysia({ name: "page-statistics" });

export default {
	id: "statistics",
	// The page reads its channels from the projects page's global channel
	// definitions ("projectChannels") and authorizes through its
	// "projectAccess" capability — both must be provided first.
	dependencies: ["projects"],
	menu,
	backend: {
		routes,
		init: async (s: PageServices) => {
			// Provider frames go to the dashboard widget topic — the same
			// topic the widget hubs publish through, so a reader that acquired
			// the provider first never silences the dashboard widgets.
			const store = createStatisticsStore({
				publish: (msg) => s.publish(WIDGET_HUB_TOPIC, msg),
			});
			// No database in --no-auth mode: the page then serves empty
			// payloads instead of recording.
			if (s.db) {
				const recorder = new StatsRecorder(s.db);
				store.setRecorder(recorder);
			}
			mountStatisticsRoutes(routes, s, store);
		},
	},
	frontend: {
		pages: ["statistics"],
	},
} satisfies PageModule;
