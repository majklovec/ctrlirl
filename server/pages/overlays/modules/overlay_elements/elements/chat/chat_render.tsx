import type { ChatLine } from "../../lib/live_chat_feed";

export type {
	ChatFeedPresentation,
	ChatRenderLine,
} from "@ui/chat/feed";
export { ChatFeedView } from "@ui/chat/feed";
export { decorateText } from "../../../../../../../shared/chat";

/** `msg.type` value marking a message removed by the platform's moderation. */
export const CHAT_BANNED_TYPE = "banned" as const;

/** A line ready to display: the buffered message plus its moderation flag. */
export interface FeedLine extends ChatLine {
	banned: boolean;
}
