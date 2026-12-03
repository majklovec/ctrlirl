/* The project entity pages, one linkable URL each. */
export const PROJECTS_LIST_URL = "/projects/";
export const projectViewUrl = (id: string): string =>
	`/projects/${encodeURIComponent(id)}/`;
