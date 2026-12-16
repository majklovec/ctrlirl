/** @jsx m */

import m from "mithril";
import { decorateText, parseSegments, upgradeEmoteUrl } from "@shared/chat";
import { currentLanguage } from "@shared/ui/i18n";

type ChatRenderPlatform = "youtube" | "twitch" | "tiktok" | "kick";

interface ChatRenderBadge {
	type?: string;
	text?: string;
	count?: number;
	url?: string;
}

export interface ChatRenderLine {
	key: string;
	platform: ChatRenderPlatform;
	ts?: number;
	username?: string;
	color?: string;
	text?: string;
	badges?: readonly ChatRenderBadge[];
	banned: boolean;
}

export interface ChatFeedPresentation {
	fontSize: number;
	fontFamily: string;
	color: string;
	fontWeight: number;
	lineHeight: number;
	messageSpacing: number;
	textAlign: "left" | "center" | "right" | "justify";
	fadeDirection: "off" | "top" | "bottom";
	fadeSize: number;
}

type ChatFeedFailureScope = "dashboard" | "overlay";

type ChatFeedAttrs = {
	lines: ChatRenderLine[];
	bottom: boolean;
	showPlatformIcons: boolean;
	showTimestamps: boolean;
	showBadges: boolean;
	feedKey: string;
	failureScope: ChatFeedFailureScope;
	presentation?: ChatFeedPresentation;
	/** Dashboard-only font size (rem) for the header zoom buttons. */
	fontSizeRem?: number;
};

const DISTANCE_THRESHOLD = 50;
const failedEmotesByScope: Record<ChatFeedFailureScope, Set<string>> = {
	dashboard: new Set(),
	overlay: new Set(),
};
const chatAutoScroll = new WeakMap<HTMLElement, boolean>();
let timestampFormatter: Intl.DateTimeFormat | undefined;
let timestampFormatterLang: string | undefined;

const PLATFORM_ICONS: Record<ChatRenderPlatform, string> = {
	twitch: `<svg viewBox="0 0 256 268" width="1em" height="1em" aria-hidden="true"><path fill="#9146ff" d="M17.46 0L0 46.56v185.21h63.14V268h46.87l36.49-36.23h54.91L256 177.68V0H17.46zm23.07 23.07H232.9v143.14l-41.47 41.47h-69.15L85.79 244.2v-36.52H40.53V23.07zm69.15 104.55h23.07V69.26h-23.07v58.36zm63.14 0h23.07V69.26h-23.07v58.36z"/></svg>`,
	youtube: `<svg viewBox="0 0 576 512" width="1em" height="1em" aria-hidden="true"><path fill="#ff0000" d="M549.66 124.63a68.28 68.28 0 0 0-48.05-48.28C458.78 64 288 64 288 64S117.22 64 74.39 76.35a68.28 68.28 0 0 0-48.05 48.28C14.48 167.83 14.48 256 14.48 256s0 88.17 11.86 131.37a68.28 68.28 0 0 0 48.05 48.28C117.22 448 288 448 288 448s170.78 0 213.61-12.35a68.28 68.28 0 0 0 48.05-48.28C561.52 344 561.52 256 561.52 256s0-88.17-11.86-131.37zM232.15 337.28V174.72L374.86 256l-142.71 81.28z"/></svg>`,
	kick: `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true"><g fill="#53fc18"><rect x="3.5" y="2" width="5" height="20" rx="1.2"/><polygon points="9,12 21,2.5 21,8.5 11.5,15.5"/><polygon points="9,12 21,21.5 21,15.5 11.5,8.5"/></g></svg>`,
	tiktok: `<svg viewBox="0 0 448 512" width="1em" height="1em" aria-hidden="true"><path fill="#eef4ff" d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z"/></svg>`,
};

function platformIcon(platform: ChatRenderPlatform): string {
	return PLATFORM_ICONS[platform];
}

export function platformStatusIcon(platform: ChatRenderPlatform): string {
	return platformIcon(platform).replace(/fill="[^"]+"/g, 'fill="currentColor"');
}

function emoteFailures(scope: ChatFeedFailureScope): Set<string> {
	return failedEmotesByScope[scope];
}

function formatTimestamp(ts: number): string {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const lang = currentLanguage();

	if (timestampFormatterLang !== lang) {
		timestampFormatterLang = lang;
		timestampFormatter = new Intl.DateTimeFormat(lang, {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		});
	}
	return timestampFormatter?.format(ts) ?? "";
}

function lineSegments(text: string, failedEmotes: Set<string>): m.Children {
	return parseSegments(text).map((segment, index) => {
		if (segment.kind === "text") {
			return <span key={index}>{m.trust(decorateText(segment.value))}</span>;
		}

		if (segment.kind === "emoji") {
			return (
				<span class="chat-emoji" key={index} title={`:${segment.name}:`}>
					{segment.value}
				</span>
			);
		}

		if (failedEmotes.has(segment.id)) {
			return (
				<span class="chat-emote-name" key={index}>
					{segment.name}
				</span>
			);
		}

		const rawUrl =
			segment.url ?? `https://files.kick.com/emotes/${segment.id}/fullsize`;
		const src = upgradeEmoteUrl(rawUrl);

		return (
			<img
				class="chat-emote"
				key={index}
				style="height:1em;width:auto;vertical-align:-0.15em;margin:0 1px"
				src={src}
				alt={segment.name}
				loading="lazy"
				onerror={() => {
					failedEmotes.add(segment.id);
					m.redraw();
				}}
			/>
		);
	});
}

function renderBadges(
	badges: readonly ChatRenderBadge[] | undefined,
): m.Children {
	const images = (badges ?? []).filter((badge) => badge.url);
	if (!images.length) return null;

	return (
		<span class="chat-badges">
			{images.map((badge, index) => {
				const label = badge.text ?? badge.type ?? "";
				const title = badge.count ? `${label} (${badge.count})` : label;
				return (
					<img
						class="chat-badge"
						key={index}
						style="display:inline-block;height:1em;width:auto;vertical-align:middle"
						src={badge.url}
						alt={label}
						title={title}
						loading="lazy"
					/>
				);
			})}
		</span>
	);
}

function feedStyle(attrs: ChatFeedAttrs): string | undefined {
	const { presentation, bottom, lines, fontSizeRem } = attrs;
	if (!presentation)
		return fontSizeRem == null ? undefined : `font-size:${fontSizeRem}rem`;

	const {
		fontSize,
		fontFamily,
		color,
		fontWeight,
		lineHeight,
		textAlign,
		fadeDirection,
		fadeSize,
	} = presentation;
	return [
		"min-width:0",
		"white-space:normal",
		"height:100%",
		"overflow:hidden",
		"display:flex",
		"flex-direction:column",
		bottom ? "justify-content:flex-end" : "",
		`font-size:${fontSize}px`,
		`font-family:${fontFamily}`,
		`color:${color}`,
		`font-weight:${fontWeight}`,
		`line-height:${lineHeight}`,
		`text-align:${textAlign}`,
		fadeDirection === "bottom"
			? `--ov-chat-fade-opaque:#fff;--ov-chat-fade-clear:#fff0;-webkit-mask-image:linear-gradient(180deg,#fff 0,#fff calc(100% - ${fadeSize}px),#fff0 100%);mask-image:linear-gradient(180deg,#fff 0,#fff calc(100% - ${fadeSize}px),#fff0 100%)`
			: fadeDirection === "top" && lines.length >= 3
				? `--ov-chat-fade-opaque:#fff;--ov-chat-fade-clear:#fff0;-webkit-mask-image:linear-gradient(0deg,#fff 0,#fff calc(100% - ${fadeSize}px),#fff0 100%);mask-image:linear-gradient(0deg,#fff 0,#fff calc(100% - ${fadeSize}px),#fff0 100%)`
				: "",
	]
		.filter(Boolean)
		.join(";");
}

function lineStyle(
	line: ChatRenderLine,
	presentation: ChatFeedPresentation | undefined,
): string | undefined {
	if (!presentation) return undefined;
	const spacing = presentation.messageSpacing
		? `margin-bottom:${presentation.messageSpacing}px;`
		: "";
	return `min-width:0;text-align:${presentation.textAlign};${spacing}${
		line.banned ? "opacity:0.5" : ""
	}`;
}

export const ChatFeedView: m.Component<ChatFeedAttrs> = {
	oncreate(vnode) {
		const el = vnode.dom as HTMLElement;
		chatAutoScroll.set(el, true);

		if (vnode.attrs.bottom) {
			requestAnimationFrame(() => {
				if (el.isConnected) el.scrollTop = el.scrollHeight;
			});
		}
	},

	onupdate(vnode) {
		const el = vnode.dom as HTMLElement;
		if (!vnode.attrs.bottom) {
			if (el.scrollTop > 0) el.scrollTop = 0;
			return;
		}

		if (!chatAutoScroll.get(el)) return;
		requestAnimationFrame(() => {
			if (el.isConnected && chatAutoScroll.get(el)) {
				el.scrollTop = el.scrollHeight;
			}
		});
	},

	onremove(vnode) {
		chatAutoScroll.delete(vnode.dom as HTMLElement);
	},

	view(vnode) {
		const {
			lines,
			bottom,
			showPlatformIcons,
			showTimestamps,
			showBadges,
			feedKey,
			failureScope,
			presentation,
		} = vnode.attrs;
		const failedEmotes = emoteFailures(failureScope);

		return (
			<div
				class={bottom ? "chat-feed chat-feed-bottom" : "chat-feed"}
				key={feedKey}
				style={feedStyle(vnode.attrs)}
				onscroll={(event: Event) => {
					if (!bottom) return;
					const el = event.currentTarget as HTMLElement;
					const distance = el.scrollHeight - el.clientHeight - el.scrollTop;
					chatAutoScroll.set(el, distance <= DISTANCE_THRESHOLD);
				}}
			>
				{lines.map((line) => (
					<div
						class={line.banned ? "chat-line chat-line-banned" : "chat-line"}
						key={line.key}
						style={lineStyle(line, presentation)}
					>
						{showPlatformIcons && (
							<span class="chat-icon" title={line.platform}>
								{m.trust(platformIcon(line.platform))}
							</span>
						)}

						{showTimestamps && line.ts != null && (
							<span class="chat-time" title={new Date(line.ts).toISOString()}>
								{formatTimestamp(line.ts)}
							</span>
						)}

						{showBadges ? renderBadges(line.badges) : null}

						{line.username && (
							<>
								<span
									class="chat-user"
									style={
										presentation
											? `${line.color ? `color:${line.color};` : ""}${
													line.banned ? "text-decoration:line-through" : ""
												}`
											: line.color
												? `color:${line.color}`
												: undefined
									}
								>
									{line.username}
								</span>
								<span class="chat-separator">:&nbsp;</span>
							</>
						)}

						<span
							class="chat-text"
							style={
								presentation
									? `word-break:break-word;${
											line.banned ? "text-decoration:line-through" : ""
										}`
									: undefined
							}
						>
							{lineSegments(line.text ?? "", failedEmotes)}
						</span>
					</div>
				))}
			</div>
		);
	},
};
