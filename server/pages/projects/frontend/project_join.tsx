import {
	ApiError,
	apiErrorMessage,
	apiJson,
	isUnauthorized,
} from "@ui/api_client";
import { Button, Card } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";

type PreviewError = { kind: "invalid" } | { kind: "request"; message: string };
type JoinedProject = { name: string; role: string };
type Attrs = { token: string };

export function joinTokenFromPath(pathname: string): string {
	const match = pathname.match(/^\/projects\/join\/([^/]+)$/);
	return match ? decodeURIComponent(match[1]) : "";
}

export const ProjectJoin: m.ClosureComponent<Attrs> = ({ attrs }) => {
	const path = `/api/projects/join/${encodeURIComponent(attrs.token)}`;
	let projectName: string | null = null;
	let previewBusy = false;
	let previewError: PreviewError | null = null;
	let joinBusy = false;
	let joined: JoinedProject | null = null;
	let joinFailed = false;

	async function loadPreview(): Promise<void> {
		if (previewBusy) return;
		previewBusy = true;
		previewError = null;
		m.redraw();
		try {
			const body = await apiJson<{ project?: { name?: unknown } }>(path);
			const name = body.project?.name;
			if (typeof name !== "string" || !name.trim()) {
				throw new Error("Invalid invite preview response");
			}
			projectName = name;
		} catch (err) {
			if (isUnauthorized(err)) {
				location.replace("/login");
				return;
			}
			previewError =
				err instanceof ApiError && [404, 409, 410].includes(err.status)
					? { kind: "invalid" }
					: { kind: "request", message: apiErrorMessage(err) };
		} finally {
			previewBusy = false;
			m.redraw();
		}
	}

	async function acceptInvite(): Promise<void> {
		if (joinBusy || projectName === null) return;
		joinBusy = true;
		joinFailed = false;
		m.redraw();
		try {
			const result = await apiJson<{ project: JoinedProject }>(path, {
				method: "POST",
			});
			joined = result.project;
		} catch (err) {
			if (isUnauthorized(err)) location.replace("/login");
			joinFailed = true;
		} finally {
			joinBusy = false;
			m.redraw();
		}
	}

	return {
		oncreate: () => void loadPreview(),
		view: () =>
			joined ? (
				<Card>
					<p class="ok">
						{t("projects.join.joined", {
							project: joined.name,
							role: t(`projects.role.${joined.role}`),
						})}
					</p>
					<div class="actions">
						<Button
							label={t("projects.join.open")}
							class="secondary"
							onclick={() => (location.href = "/projects/")}
						/>
					</div>
				</Card>
			) : (
				<Card title={t("projects.join.title")}>
					{projectName !== null ? (
						<p class="join-project-name">{projectName}</p>
					) : previewError ? (
						<p class="error">
							{previewError.kind === "invalid"
								? t("projects.join.failed")
								: previewError.message}
						</p>
					) : (
						<p class="muted">{t("mgmt.loading")}</p>
					)}
					{joinFailed ? <p class="error">{t("projects.join.failed")}</p> : null}
					<div class="actions">
						{previewError ? (
							<Button
								label={t("assets.retry")}
								onclick={() => void loadPreview()}
							/>
						) : (
							<Button
								label={t("projects.join.accept")}
								disabled={joinBusy || projectName === null}
								onclick={() => void acceptInvite()}
							/>
						)}
					</div>
				</Card>
			),
	};
};
