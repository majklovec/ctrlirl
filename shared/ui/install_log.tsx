/** @jsx m */
import m from "mithril";
import type { LogEntry } from "@shared/log_messages";
import { t } from "@shared/ui/i18n";

/** The install-progress log shared by the setup wizard and the settings
 * page: a titled block listing log entries (with repeat counts) or the
 * "waiting" placeholder while the first lines have not arrived yet. */
export const installLogBlock = (entries: readonly LogEntry[]): m.Children => (
	<div class="install-log">
		<span class="install-log-title">{t("setup.install_log")}</span>
		<code class="install-log-entries">
			{entries.length
				? entries.map((entry) => (
						<li key={entry.id} class={`install-log-${entry.level}`}>
							{entry.message}
							{(entry.count ?? 1) > 1 ? ` ×${entry.count}` : null}
						</li>
					))
				: t("setup.install_wait")}
		</code>
	</div>
);
