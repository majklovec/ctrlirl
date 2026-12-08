import { beforeAll, describe, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import m from "mithril";
import { ChatFeedView } from "../shared/ui/chat/feed";

let chat: typeof import("../server/pages/dashboards/modules/chat/frontend");

beforeAll(async () => {
    const result = await Bun.build({
        entrypoints: [new URL("../server/pages/dashboards/modules/chat/frontend.tsx", import.meta.url).pathname],
        target: "browser",
        format: "cjs",
        external: ["mithril"],
        loader: { ".css": "text" },
        plugins: [{
            name: "chat-browser-shell",
            setup(build) {
                build.onLoad({ filter: /shared\/ui\/(?:i18n|components\/ui)\.tsx$/ }, () => ({
                    // Stub only the i18n surface the chat bundle imports: t,
                    // currentLanguage, i18nReady and the <LanguageSelect/> that
                    // the shared Page shell renders in its header.
                    contents:
                        "export const currentLanguage = () => 'en'; export const t = (key) => key; " +
                        "export const i18nReady = Promise.resolve(); export const LanguageSelect = {};",
                    loader: "js",
                }));
            },
        }],
    });
    if (!result.success) throw new AggregateError(result.logs, "Chat test bundle failed");
    const module = { exports: {} };
    runInNewContext(await result.outputs[0].text(), {
        module,
        exports: module.exports,
        require: createRequire(import.meta.url),
        window: { addEventListener() {} },
    });
    chat = module.exports as typeof chat;
});

function emoteImages(text: string): m.Vnode[] {
    chat.default.onFrame?.("widget.snapshot", {
        chat: { "kick:example": { connected: true, messages: [{ id: text, text }] } },
    });
    const feed = chat.chatFeed({ id: "emote-test", config: { kick: "example" } }, { channel: "", channels: [{ platform: "kick", channel: "example" }] });
    if (!feed || typeof feed !== "object" || Array.isArray(feed) || !("tag" in feed)) {
        throw new Error("Missing chat feed");
    }
    return emoteImagesFromView(renderFeed(feed));
}

function renderFeed(feed: { tag: unknown; attrs: unknown }): m.Children {
    const component = feed.tag;
    if (
        typeof component !== "object" ||
        component === null ||
        !("view" in component) ||
        typeof component.view !== "function"
    ) {
        throw new Error("Missing chat feed component");
    }
    const view = Reflect.apply(component.view, component, [feed]) as
        | m.Children
        | undefined;
    if (view === undefined) throw new Error("Chat feed rendered no vnode");
    return view;
}

function emoteImagesFromView(view: m.Children): m.Vnode[] {
    const images: m.Vnode[] = [];
    function visit(node: m.Children): void {
        if (Array.isArray(node)) {
            node.forEach(visit);
        } else if (node && typeof node === "object" && "tag" in node) {
            if (
                node.tag === "img" &&
                Reflect.get(node.attrs, "className") === "chat-emote"
            )
                images.push(node);
            visit(node.children);
        }
    }
    visit(view);
    return images;
}

describe("Kick emotes in the shared dashboard and overlay feed", () => {
    test("renders adjacent collectible emotes with valid Kick image URLs", () => {
        const images = emoteImages("[emote:5748013:collectiblesRAGEY][emote:5748062:collectiblesErm]");
        expect(images.map((image) => Reflect.get(image.attrs, "src"))).toEqual([
            "https://files.kick.com/emotes/5748013/fullsize",
            "https://files.kick.com/emotes/5748062/fullsize",
        ]);
        expect(images.map((image) => Reflect.get(image.attrs, "alt"))).toEqual([
            "collectiblesRAGEY",
            "collectiblesErm",
        ]);
    });

    test("renders global and channel emotes mixed with text", () => {
        expect(emoteImages("Hello [emote:37226:KEKW] [emote:6213260:mikesesWW]!")
            .map((image) => Reflect.get(image.attrs, "src"))).toEqual([
                "https://files.kick.com/emotes/37226/fullsize",
                "https://files.kick.com/emotes/6213260/fullsize",
            ]);
    });

    test("keeps direct emote CDN URLs working", () => {
        expect(emoteImages("https://cdn.7tv.app/emote/example/1x.webp")
            .map((image) => Reflect.get(image.attrs, "src"))).toEqual([
                "https://cdn.7tv.app/emote/example/4x.webp",
            ]);
        expect(emoteImages("Plain text :unknown:")).toEqual([]);
    });

    test("renders overlay lines through the shared feed with inline styles", () => {
        const feed = m(ChatFeedView, {
            lines: [
                {
                    key: "overlay:1",
                    platform: "kick",
                    text: "[emote:5748013:collectiblesRAGEY]",
                    banned: false,
                },
            ],
            bottom: false,
            showPlatformIcons: true,
            showTimestamps: false,
            showBadges: false,
            feedKey: "overlay-feed",
            failureScope: "overlay",
            presentation: {
                fontSize: 24,
                fontFamily: "Inter",
                color: "#ffffff",
                fontWeight: 600,
                lineHeight: 1.2,
                messageSpacing: 4,
                textAlign: "left",
                fadeDirection: "off",
                fadeSize: 96,
            },
        });
        const view = renderFeed(feed);
        const images = emoteImagesFromView(view);
        expect(images.map((image) => Reflect.get(image.attrs, "src"))).toEqual([
            "https://files.kick.com/emotes/5748013/fullsize",
        ]);
        if (!view || typeof view !== "object" || !("attrs" in view)) {
            throw new Error("Missing overlay feed vnode");
        }
        const style = String(Reflect.get(view.attrs, "style"));
        expect(style).toContain("font-size:24px");
        expect(style).toContain("white-space:normal");
    });
});
