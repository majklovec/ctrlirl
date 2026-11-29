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
