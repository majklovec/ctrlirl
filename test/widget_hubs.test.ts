/*
 * The channel widget hubs of the dashboards (chat, chatters, last
 * chatters): which specs each holds in the shared provider registry, in
 * which order it acquires and releases them, and what its snapshot shows.
 * The registry itself is replaced by a recorder, so nothing connects.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	spyOn,
	test,
} from "bun:test";
import { ChatChannelManager } from "../server/pages/dashboards/modules/chat/backend";
import { ChattersChannelManager } from "../server/pages/dashboards/modules/chatters/backend";
import { LastChattersChannelManager } from "../server/pages/dashboards/modules/lastchatters/backend";
import { channelProviders } from "@shared/channel_providers/registry";

/** A widget without a channel contributes `null` or an empty spec. */
const specs = (...list: (string | null)[]) =>
	new Set(list) as unknown as Set<string>;

describe("channel widget hubs", () => {
	/** `+spec` for an acquire, `-spec` for a release, in call order. */
	const calls: string[] = [];
	const publishers: unknown[] = [];
	const spies: { mockRestore(): void }[] = [];
	const publish = () => {};

	beforeAll(() => {
		spies.push(
			spyOn(channelProviders, "acquire").mockImplementation(
				(list, publisher) => {
					for (const spec of list) calls.push(`+${spec}`);
					publishers.push(publisher);
				},
			),
			spyOn(channelProviders, "release").mockImplementation((list) => {
				for (const spec of list) calls.push(`-${spec}`);
			}),
		);
	});
	beforeEach(() => {
		calls.length = 0;
		publishers.length = 0;
	});
	afterAll(() => {
		for (const spy of spies) spy.mockRestore();
	});

	for (const [name, create] of [
		["chat", () => new ChatChannelManager(publish)],
		["chatters", () => new ChattersChannelManager(publish)],
		["last chatters", () => new LastChattersChannelManager(publish)],
	] as const) {
		test(`the ${name} hub holds the specs of its last sync`, () => {
			const hub = create();
			hub.sync(specs("twitch:a", "kick:b", "", null));
			expect(calls).toEqual(["+twitch:a", "+kick:b"]);
			expect(publishers).toEqual([publish, publish]);
			expect(hub.startedChannels()).toEqual(["twitch:a", "kick:b"]);

			// What is new is acquired before what was dropped is released.
			calls.length = 0;
			hub.sync(specs("kick:b", "youtube:c"));
			expect(calls).toEqual(["+youtube:c", "-twitch:a"]);
			expect(hub.startedChannels()).toEqual(["kick:b", "youtube:c"]);

			calls.length = 0;
			hub.sync(specs("kick:b", "youtube:c"));
			expect(calls).toEqual([]);

			hub.destroy();
			expect(calls).toEqual(["-kick:b", "-youtube:c"]);
			expect(hub.startedChannels()).toEqual([]);

			calls.length = 0;
			hub.destroy();
			expect(calls).toEqual([]);
		});
	}

	test("the chat hub also holds what its viewers need, once per spec", () => {
		const hub = new ChatChannelManager(publish);
		hub.sync(specs("twitch:a"));
		hub.acquire(["twitch:a", "kick:v", "kick:v"]);
		hub.acquire(["kick:v"]);
		expect(calls).toEqual(["+twitch:a", "+kick:v"]);
		expect(hub.startedChannels()).toEqual(["twitch:a", "kick:v"]);

		// The widgets let go of twitch:a; a viewer still needs it.
		calls.length = 0;
		hub.sync(specs());
		expect(calls).toEqual([]);

		hub.release(["kick:v"]);
		expect(calls).toEqual([]);
		hub.release(["kick:v", "twitch:a"]);
		expect(calls).toEqual(["-twitch:a", "-kick:v"]);
		expect(hub.startedChannels()).toEqual([]);

		// One release too many is not held against the next viewer.
		hub.release(["kick:v"]);
		calls.length = 0;
		hub.acquire(["kick:v"]);
		expect(calls).toEqual(["+kick:v"]);

		calls.length = 0;
		hub.destroy();
		expect(calls).toEqual(["-kick:v"]);
	});

	test("snapshots show the held channels only", () => {
		const line = { id: "1" } as never;
		const snapshots = [
			spyOn(channelProviders, "snapshot").mockReturnValue({
				"twitch:a": line,
				"twitch:other": line,
			}),
			spyOn(channelProviders, "chatterSnapshot").mockReturnValue({
				"twitch:a": [["ann", 5]],
				"twitch:other": [["bob", 6]],
			}),
			spyOn(channelProviders, "chatterHistorySnapshot").mockReturnValue({
				"twitch:a": [{ t: 60_000, list: [["ann", 5]] }],
			}),
			spyOn(channelProviders, "recentChatters").mockImplementation(
				(spec, minutes) => [[`${spec} within ${minutes} min`, 7]],
			),
		];
		try {
			const chat = new ChatChannelManager(publish);
			chat.sync(specs("twitch:a", "kick:quiet"));
			expect(chat.snapshot()).toEqual({ "twitch:a": line });

			const chatters = new ChattersChannelManager(publish);
			chatters.sync(specs("twitch:a", "kick:quiet"));
			expect(chatters.snapshot()).toEqual({
				"twitch:a": {
					list: [["ann", 5]],
					history: [{ t: 60_000, list: [["ann", 5]] }],
				},
				"kick:quiet": { list: [], history: [] },
			});

			const last = new LastChattersChannelManager(publish);
			last.sync(specs("twitch:a"));
			expect(last.snapshot()).toEqual({
				"twitch:a": [["twitch:a within 1440 min", 7]],
			});
		} finally {
			for (const spy of snapshots) spy.mockRestore();
		}
	});

	test("the chatters hub asks the registry for the longest history a widget wants", () => {
		const cap = spyOn(channelProviders, "setChatterSeriesCap");
		try {
			const hub = new ChattersChannelManager(publish);
			hub.sync(specs("twitch:a"), [
				{ seriesCap: "7" },
				undefined,
				{ seriesCap: "nope" },
			]);
			hub.sync(specs("twitch:a"));
			// 7 hours of per-minute samples, then the default 1 hour.
			expect(cap.mock.calls).toEqual([[420], [60]]);
		} finally {
			cap.mockRestore();
		}
	});
});
