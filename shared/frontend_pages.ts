/*
 * The page entry points of each web UI (`<PAGE_DIRS[side]>/<name>.html`).
 * Module-owned pages (`<module>/pages/*.html`) and page-slice pages
 * (`server/pages/<id>/pages/*.html`) are discovered on top of these by
 * shared/frontend.ts.
 */
export const CLIENT_PAGES = ["index", "signin", "settings", "setup"] as const;

export const SERVER_PAGES = ["login", "register", "profile"] as const;
