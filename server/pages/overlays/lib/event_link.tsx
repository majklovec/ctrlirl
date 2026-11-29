import { Icon } from "@ui/components/icons";
import { t } from "@ui/i18n";
import m from "mithril";

const CopyEventLink: m.ClosureComponent<{ url: string }> = () => {
	let copiedUrl: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let mounted = true;

	async function copy(url: string): Promise<void> {
		try {
			await navigator.clipboard.writeText(url);
		} catch {
			console.warn("Could not copy the overlay event link");
			return;
		}
		if (!mounted) return;
		copiedUrl = url;
		clearTimeout(timer);
		timer = setTimeout(() => {
			copiedUrl = undefined;
			m.redraw();
		}, 1500);
		m.redraw();
	}

	return {
		onremove() {
			mounted = false;
			clearTimeout(timer);
		},
		view: ({ attrs: { url } }) => {
			const copied = copiedUrl === url;
			const label = t("overlay.event_link");
			return (
				<button
					class={copied ? "ov-var-copy ov-copied" : "ov-var-copy"}
					type="button"
					style={{ marginTop: "2px" }}
					title={copied ? t("overlay.copied") : `${url} — ${label}`}
					aria-label={label}
					onclick={() => void copy(url)}
				>
					<Icon name="copy" class="role-icon" />
				</button>
			);
		},
	};
};

/** Raw inspector row: the link is a button, not a bindable control. */
export function eventLinkRows(
	eventUrl: ((name: string) => string) | undefined,
	eventName: string,
): m.Vnode[] {
	if (!eventUrl) return [];
	// biome-ignore lint/complexity/noUselessFragments: Adapt the typed component vnode to an untyped form row.
	return [<>{m(CopyEventLink, { url: eventUrl(eventName) })}</>];
}
