import type { BunPlugin } from "bun";

export function overlayUiStubs(i18n: string, components: string): BunPlugin {
	return {
		name: "overlay-ui-stubs",
		setup(build) {
			build.onLoad({ filter: /shared\/ui\/i18n\.tsx$/ }, () => ({
				contents: i18n,
				loader: "js",
			}));
			build.onLoad({ filter: /shared\/ui\/components\/index\.tsx$/ }, () => ({
				contents: components,
				loader: "js",
			}));
		},
	};
}
