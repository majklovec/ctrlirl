/** A message starting with @username is a DM — render it muted. */
export const DM_RE = /^\s*@[A-Za-z0-9_-]+/;

/** Escape and decorate chat text with links, mentions, and DM styling. */
export function decorateText(text: string): string {
	const escapeHtml = (value: string): string =>
		value.replace(/[&<>"']/g, (char) => {
			const entities: Record<string, string> = {
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&#039;",
			};
			return entities[char];
		});

	const urlRegex = /((?:https?:\/\/|www\.)[^\s]+)/gi;
	const mentionRegex = /(^|\s)@([A-Za-z0-9_-]+)/g;
	const isDm = DM_RE.test(text);

	return text
		.split(urlRegex)
		.map((part: string, index: number): string => {
			if (!/^(?:https?:\/\/|www\.)/i.test(part)) {
				const escaped = escapeHtml(part).replace(mentionRegex, "$1<b>@$2</b>");
				return isDm && index === 0 && escaped
					? `<span class="dm">${escaped}</span>`
					: escaped;
			}

			let url = part;
			let trailing = "";
			const trailingMatch = url.match(/[.,!?;:)\]}'"]+$/);
			if (trailingMatch) {
				trailing = trailingMatch[0];
				url = url.slice(0, -trailing.length);
			}

			const href = /^www\./i.test(url) ? `http://${url}` : url;
			return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>${escapeHtml(trailing)}`;
		})
		.join("");
}

/** Upgrade supported emote image URLs to their highest available resolution. */
export function upgradeEmoteUrl(url: string): string {
	if (url.startsWith("https://cdn.7tv.app/"))
		return url.replace(/\/[1-4]x(\.\w+)$/, "/4x$1");

	if (url.startsWith("https://cdn.betterttv.net/"))
		return url.replace(/\/[1-3]x(\.\w+)?$/, "/3x$1");

	if (url.startsWith("https://cdn.frankerfacez.com/"))
		return url.replace(/\/(?:1|2|4)$/, "/4");

	if (url.startsWith("https://static-cdn.jtvnw.net/"))
		return url.replace(/\/(?:1|2|3)\.0$/, "/3.0");

	if (/\/\/[a-z0-9.-]+\.(?:ggpht\.com|googleusercontent\.com)\//.test(url))
		return url.replace(/=s\d+(?=-|$)/, "=s0");

	return url;
}

const YOUTUBE_EMOJI: Record<string, string> = {
	smile: "😄",
	heart: "❤️",
	fire: "🔥",
	"100": "💯",
	tada: "🎉",
	cry: "😢",
	laughing: "😆",
	wink: "😉",
	sunglasses: "😎",
	thinking: "🤔",
	thumbsup: "👍",
	thumbsdown: "👎",
	pray: "🙏",
	clap: "👏",
	eyes: "👀",
	rocket: "🚀",
	star: "⭐",
	check: "✅",
	x: "❌",
	warning: "⚠️",
	heart_eyes: "😍",
	joy: "😂",
	sob: "😭",
	angry: "😠",
	cool: "😎",
	sad: "😔",
	wow: "😮",
	party: "🥳",
	hug: "🤗",
	kiss: "😘",
	blush: "😊",
	stuck_out_tongue: "😛",
	zipper_mouth: "🤐",
	neutral_face: "😐",
	smirk: "😏",
	heartbeat: "💓",
	sparkles: "✨",
	boom: "💥",
	muscle: "💪",
	ok_hand: "👌",
	v: "✌️",
	raised_hands: "🙌",
	crown: "👑",
	gem: "💎",
	gift: "🎁",
	trophy: "🏆",
	medal: "🏅",
	camera: "📷",
	video_camera: "📹",
	microphone: "🎤",
	headphones: "🎧",
	guitar: "🎸",
	game: "🎮",
	dice: "🎲",
	soccer: "⚽",
	basketball: "🏀",
	football: "🏈",
	baseball: "⚾",
	tennis: "🎾",
	"8ball": "🎱",
	bowling: "🎳",
};

/** A text, inline emote, or recognized YouTube emoji segment. */
export type ChatSegment =
	| { kind: "text"; value: string }
	| { kind: "emote"; id: string; name: string; url?: string }
	| { kind: "emoji"; name: string; value: string };

const SEGMENT_RE =
	/\[emote:(\d+):([^\]]*)\]|:([a-zA-Z0-9_+-]{1,40}):|(https?:\/\/(?:cdn\.7tv\.app|cdn\.betterttv\.net|cdn\.frankerfacez\.com|static-cdn\.jtvnw\.net|(?:yt\d|lh\d)\.(?:ggpht\.com|googleusercontent\.com)|files\.kick\.com)\/[^\s<>"']+)/g;

/** Split chat text into plain text, Kick emotes, YouTube emojis, and image URLs. */
export function parseSegments(text: string): ChatSegment[] {
	const out: ChatSegment[] = [];
	let last = 0;

	for (const match of text.matchAll(SEGMENT_RE)) {
		const index = match.index ?? 0;
		let segment: ChatSegment;

		if (match[1] !== undefined) {
			segment = {
				kind: "emote",
				id: `kick:${match[1]}`,
				name: match[2].trim(),
				url: `https://files.kick.com/emotes/${match[1]}/fullsize`,
			};
		} else if (match[3] !== undefined) {
			const name = match[3];
			const emoji = YOUTUBE_EMOJI[name];
			if (!emoji) continue;
			segment = { kind: "emoji", name, value: emoji };
		} else if (match[4] !== undefined) {
			const url = match[4];
			segment = {
				kind: "emote",
				id: url,
				name: url.split("/").pop() ?? "emote",
				url,
			};
		} else {
			continue;
		}

		if (index > last)
			out.push({ kind: "text", value: text.slice(last, index) });
		out.push(segment);
		last = index + match[0].length;
	}

	if (last < text.length) out.push({ kind: "text", value: text.slice(last) });

	return out;
}
