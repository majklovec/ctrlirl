import type { Params } from "../../../shared/contracts/backend_module";
import { ApiError, requireString } from "../../../shared/params";
import { PIPELINES_DIR } from "./config";
import { core, data } from "./core";
import {
	removePipelineRepository,
	syncPipelineRepository,
} from "./pipeline_repos";
import {
	createPipelineFile,
	deletePipelineFile,
	pipelinesByPrefix,
	readPipelineFile,
	updatePipelineFile,
} from "./pipelines";
import { listPipelines } from "./sources";

export const repositories = (): string[] => data().pipelineRepositories ?? [];

/** Return the refreshed list and repository counts in one RPC response. */
async function pipelinesPayload() {
	const pipelines = await listPipelines();
	return {
		pipelines,
		repositoryCounts: pipelinesByPrefix(
			pipelines.map((p) => p.id),
			repositories(),
		),
	};
}

async function saveRepositories(next: string[]): Promise<void> {
	data().pipelineRepositories = next;
	await core.saveState();
}

const pipelineId = (p: Params): string => requireString(p, "id").trim();
const repositoryParam = (p: Params): string =>
	requireString(p, "repository").trim();

export async function pipelineMethod(
	method: string,
	p: Params,
): Promise<unknown> {
	switch (method) {
		case "pipelines.list":
			return { dir: PIPELINES_DIR, ...(await pipelinesPayload()) };
		case "pipelines.get": {
			const id = pipelineId(p);
			return { id, content: await readPipelineFile(id, PIPELINES_DIR) };
		}
		case "pipelines.create":
		case "pipelines.update": {
			const id = pipelineId(p);
			const save =
				method === "pipelines.create" ? createPipelineFile : updatePipelineFile;
			await save(id, requireString(p, "content"), PIPELINES_DIR);
			return { id, ...(await pipelinesPayload()) };
		}
		case "pipelines.delete": {
			const id = pipelineId(p);
			await deletePipelineFile(id, PIPELINES_DIR);
			return { id, ...(await pipelinesPayload()) };
		}
		case "pipelines.repositories.add":
		case "pipelines.repositories.update": {
			const repository = repositoryParam(p);
			const adding = method === "pipelines.repositories.add";
			if (!adding && !repositories().includes(repository)) {
				throw new ApiError(`Repository not configured: ${repository}`, 404);
			}
			const result = await syncPipelineRepository(repository, PIPELINES_DIR);
			if (adding) {
				await saveRepositories(
					[...new Set(repositories()).add(repository)].sort(),
				);
			}
			return {
				repositories: repositories(),
				result,
				...(await pipelinesPayload()),
			};
		}
		case "pipelines.repositories.remove": {
			const repository = repositoryParam(p);
			await removePipelineRepository(repository, PIPELINES_DIR);
			await saveRepositories(repositories().filter((r) => r !== repository));
			return { repositories: repositories(), ...(await pipelinesPayload()) };
		}
		case "pipelines.repositories.updateAll": {
			const results = [];
			for (const repository of repositories()) {
				results.push(await syncPipelineRepository(repository, PIPELINES_DIR));
			}
			return {
				repositories: repositories(),
				results,
				...(await pipelinesPayload()),
			};
		}
		default:
			throw new ApiError(`Unknown method: ${method}`, 404);
	}
}
