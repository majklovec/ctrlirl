/*
 * The devices registry (server/pages/devices/backend/registry.ts) driven
 * with fake sockets and a fake clock: what a device and its viewers are
 * sent, what is published to the viewers topic, and when the per-project
 * device list (`devices.changed`) is re-published.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	jest,
	test,
} from "bun:test";
import type { Socket, WsData } from "../server/core/runtime";
import { createDevices } from "../server/pages/devices/backend/registry";
import { i18nReady } from "../shared/i18n";

type Frame = Record<string, unknown>;
type Devices = ReturnType<typeof createDevices>;

/** A socket that records what the registry sends it and how it is closed. */
function fakeSocket(data: WsData) {
	const socket = {
		data,
		readyState: WebSocket.OPEN as number,
		sent: [] as Frame[],
		topics: [] as string[],
		closed: null as string | null,
		send(message: string) {
			socket.sent.push(JSON.parse(message) as Frame);
			return message.length;
		},
		close(code?: number, reason?: string) {
			socket.closed = `${code} ${reason}`;
			socket.readyState = WebSocket.CLOSED;
		},
		subscribe(topic: string) {
			socket.topics.push(topic);
		},
		/** The frames sent since the last call. */
		take() {
			return socket.sent.splice(0);
		},
	};
	return socket satisfies Socket;
}

const TOKENS: Record<string, string> = { "token-p": "P", "token-q": "Q" };

describe("devices registry", () => {
	let devices: Devices;
	/** Every published frame since the last `take`, with its topic. */
	const published: { topic: string; frame: Frame }[] = [];
	const reports: unknown[] = [];

	const take = () => published.splice(0);
	/** `<topic> <event>` of the frames published since the last `take`. */
	const events = () =>
		take().map(({ topic, frame }) => `${topic} ${String(frame.event)}`);
	/** The device lists published since the last `take`, as ids per topic. */
	const lists = () =>
		take()
			.filter(({ frame }) => frame.event === "devices.changed")
			.map(
				({ topic, frame }) =>
					`${topic} [${(frame.data as { id: string }[]).map((d) => d.id).join(",")}]`,
			);

	const device = (id: string, project = "P", role?: "ctrlink_relay") => {
		const socket = fakeSocket({
			kind: "device",
			id,
			address: "10.0.0.1",
			project,
			role,
		});
		devices.open(socket);
		return socket;
	};
	const viewer = (id: string) => {
		const socket = fakeSocket({ kind: "viewer", id, user: "alice" });
		devices.open(socket);
		return socket;
	};
	const say = (socket: Socket, message: unknown) =>
		devices.message(socket, JSON.stringify(message));
	const status = (data: Frame = {}) => ({
		type: "event",
		event: "status",
		data: { modules: {}, ...data },
	});
	/** Let the list throttle's tick pass. */
	const tick = () => jest.advanceTimersByTime(2_000);

	beforeAll(async () => {
		await i18nReady;
		jest.useFakeTimers();
	});
	beforeEach(() => {
		devices = createDevices({
			publish: (topic, message) =>
				published.push({ topic, frame: JSON.parse(message) as Frame }),
			projectForToken: (token) => (token ? (TOKENS[token] ?? null) : null),
			onMetricsReport: (msg) => reports.push(msg),
		});
		published.length = 0;
		reports.length = 0;
	});
	afterAll(() => {
		jest.useRealTimers();
	});

	describe("a connection request", () => {
		const connection = (headers: Record<string, string>, query = "") => {
			const request = new Request(`http://localhost/device${query}`, {
				headers,
			});
			return devices.deviceConnection(
				request,
				new URL(request.url),
				"10.0.0.9",
			);
		};
		const refusal = async (result: WsData | Response) => {
			if (!(result instanceof Response)) throw new Error("not refused");
			return `${result.status} ${await result.text()}`;
		};

		test("needs a valid device id and a project token", async () => {
			const token = { authorization: "Bearer token-p" };
			expect(await refusal(connection(token))).toBe(
				"400 Missing or invalid x-device-id\n",
			);
			expect(
				await refusal(connection({ ...token, "x-device-id": "bad id" })),
			).toBe("400 Missing or invalid x-device-id\n");
			expect(await refusal(connection({ "x-device-id": "a" }))).toBe(
				"401 Unauthorized\n",
			);
			expect(
				await refusal(
					connection({ "x-device-id": "a", authorization: "Bearer nope" }),
				),
			).toBe("401 Unauthorized\n");
			expect(
				await refusal(
					connection({ "x-device-id": "a", authorization: "Basic token-p" }),
				),
			).toBe("401 Unauthorized\n");
		});

		test("describes the socket: id, address, project and a registered role", () => {
			const token = { authorization: "bearer  token-p" };
			expect(connection({ ...token, "x-device-id": "a" })).toEqual({
				kind: "device",
				id: "a",
				address: "10.0.0.9",
				project: "P",
				role: undefined,
			});
			expect(
				connection({
					...token,
					"x-device-id": "a",
					"x-device-role": "ctrlink_relay",
				}),
			).toMatchObject({ role: "ctrlink_relay" });
			expect(
				connection({ ...token, "x-device-id": "a", "x-device-role": "nope" }),
			).toMatchObject({ role: undefined });
			// The id may come from the query; the header wins.
			expect(connection(token, "?id=from-query")).toMatchObject({
				id: "from-query",
			});
			expect(
				connection({ ...token, "x-device-id": "a" }, "?id=from-query"),
			).toMatchObject({ id: "a" });
		});

		test("is forbidden for a device that belongs to another project", async () => {
			device("a", "P");
			expect(
				await refusal(
					connection({ "x-device-id": "a", authorization: "Bearer token-q" }),
				),
			).toBe("403 Forbidden\n");
		});
	});

	describe("a device", () => {
		test("coming online is announced to its viewers and the project's list", () => {
			device("a", "P", "ctrlink_relay");
			const frames = take();
			expect(
				frames.map(({ topic, frame }) => `${topic} ${frame.event}`),
			).toEqual([
				"viewers:a device",
				"viewers:a log",
				"devices:P devices.changed",
			]);
			expect(frames[0].frame.data).toEqual({
				id: "a",
				role: "ctrlink_relay",
				online: true,
				connectedAt: Date.now(),
				lastSeen: Date.now(),
				address: "10.0.0.1",
			});
			expect(frames[1].frame.data).toEqual({
				entries: [
					{
						id: expect.any(Number),
						origin: "server",
						at: Date.now(),
						level: "info",
						section: "Device",
						message: "Device online (10.0.0.1)",
					},
				],
			});
			expect(frames[2].frame.data).toEqual(devices.summaries("P"));
			expect(devices.ownsDevice("a", "P")).toBe(true);
			expect(devices.ownsDevice("a", "Q")).toBe(false);
		});

		test("reports its identity in a hello; only valid, changed fields count", () => {
			const a = device("a");
			take();
			say(a, {
				type: "hello",
				id: "a",
				hostname: "relay-1",
				color: "#112233",
				language: "cs",
				version: "1.2.3",
				role: "ctrlink_relay",
			});
			expect(events()).toEqual([
				"viewers:a device",
				"devices:P devices.changed",
			]);
			expect(devices.summaries("P")[0]).toMatchObject({
				hostname: "relay-1",
				color: "#112233",
				language: "cs",
				version: "1.2.3",
				role: "ctrlink_relay",
			});

			// The same values again, and values that fail their checks.
			say(a, { type: "hello", id: "a", hostname: "relay-1", color: "#112233" });
			say(a, {
				type: "hello",
				id: "a",
				hostname: "",
				color: "red",
				language: "xx",
				version: "",
				role: "nope",
			});
			expect(events()).toEqual([]);
			expect(devices.summaries("P")[0]).toMatchObject({
				hostname: "relay-1",
				color: "#112233",
				language: "cs",
			});
		});

		test("has its status cached with the dashboard actions and forwarded", () => {
			const a = device("a");
			take();
			say(a, status({ setupRequired: true }));
			expect(take()).toEqual([
				{
					topic: "viewers:a",
					frame: {
						type: "event",
						event: "status",
						data: { modules: {}, setupRequired: true, actions: [] },
					},
				},
			]);
			expect(devices.getDevice("a")?.status as unknown).toEqual({
				modules: {},
				setupRequired: true,
				actions: [],
			});
			expect(
				viewer("a")
					.take()
					.map((frame) => frame.event),
			).toEqual(["device", "log", "status"]);
		});

		test("changing its role in a status publishes the device and the list at once, not the status", () => {
			const a = device("a");
			take();
			say(a, status({ role: "ctrlink_relay" }));
			expect(events()).toEqual([
				"viewers:a device",
				"devices:P devices.changed",
			]);
			// An unregistered role is forwarded but changes nothing.
			say(a, status({ role: "nope" }));
			expect(events()).toEqual(["viewers:a status"]);
			expect(devices.summaries("P")[0].role).toBe("ctrlink_relay");
		});

		test("has its retained frames and summary fields kept while it is connected", () => {
			const a = device("a");
			say(a, { type: "event", event: "stats", retain: true, data: 1 });
			say(a, { type: "event", event: "stats", retain: true, data: 2 });
			say(a, { type: "event", event: "tick", data: 3 });
			say(a, {
				type: "event",
				event: "modems",
				module: "modems",
				summary: { signal: 4 },
			});
			say(a, status({ summary: { battery: 80 } }));
			expect(devices.summaries("P")[0]).toMatchObject({
				signal: 4,
				battery: 80,
			});
			expect(
				viewer("a")
					.take()
					.map((frame) => [frame.event, frame.data]),
			).toEqual([
				["device", expect.any(Object)],
				["log", expect.any(Object)],
				["status", expect.any(Object)],
				["stats", 2],
			]);

			devices.close(a, 1006, "");
			// The status summary stays; the live frames go with the connection.
			expect(devices.summaries("P")[0]).toMatchObject({ battery: 80 });
			expect(devices.summaries("P")[0]).not.toHaveProperty("signal");
			expect(
				viewer("a")
					.take()
					.map((frame) => frame.event),
			).toEqual(["device", "log", "status"]);
		});

		test("pushes its log: a reset replaces it, entries update by id, a clear empties it", () => {
			const a = device("a");
			take();
			const entry = (id: number, message: string) => ({
				id,
				origin: "device",
				at: Date.now() + id,
				level: "info",
				section: "S",
				message,
			});
			const history = () =>
				(
					viewer("a").take()[1].data as { entries: { message: string }[] }
				).entries.map((e) => e.message);

			say(a, {
				type: "event",
				event: "log",
				data: { reset: true, entries: [entry(1, "one"), entry(2, "two")] },
			});
			// A reset is forwarded as the merged history, server entries included.
			expect(take()[0].frame.data).toMatchObject({
				reset: true,
				entries: [
					{ message: "Device online (10.0.0.1)" },
					{ message: "one" },
					{ message: "two" },
				],
			});

			const update = {
				type: "event",
				event: "log",
				data: { entries: [entry(2, "two!"), entry(3, "three")] },
			};
			say(a, update);
			expect(take()).toEqual([{ topic: "viewers:a", frame: update }]);
			expect(history()).toEqual([
				"Device online (10.0.0.1)",
				"one",
				"two!",
				"three",
			]);

			say(a, { type: "event", event: "log", data: {} });
			say(a, { type: "event", event: "log" });
			expect(take()).toEqual([]);

			say(a, {
				type: "event",
				event: "log",
				data: { reset: true, cleared: true, entries: [] },
			});
			expect(take()[0].frame.data).toEqual({
				reset: true,
				cleared: true,
				entries: [],
			});
			expect(history()).toEqual([]);
		});

		test("hands a metrics report to the sink and nothing to the viewers", () => {
			const a = device("a");
			take();
			const report = { type: "metrics.report", samples: [] };
			say(a, report);
			expect(reports).toEqual([report]);
			expect(take()).toEqual([]);
		});

		test("is ignored when it sends no JSON object, or from a socket that is not its current one", () => {
			const a = device("a");
			take();
			devices.message(a, "nope");
			devices.message(a, "[1]");
			say(a, { type: "nope" });
			say(
				fakeSocket({ kind: "device", id: "a", address: "", project: "P" }),
				status(),
			);
			expect(take()).toEqual([]);
		});
	});

	describe("a viewer", () => {
		test("of a device nobody has seen gets an offline device and does not create it", () => {
			const ghost = viewer("ghost");
			expect(ghost.topics).toEqual(["viewers:ghost"]);
			expect(ghost.take()).toEqual([
				{
					type: "event",
					event: "device",
					data: { id: "ghost", online: false },
				},
				{ type: "event", event: "log", data: { reset: true, entries: [] } },
			]);
			expect(devices.getDevice("ghost")).toBeUndefined();
			expect(take()).toEqual([]);
		});

		test("is told what is wrong with a request", () => {
			const failed = (
				id: unknown,
				method: string,
				error: string,
				code: number,
			) => ({
				type: "response",
				id,
				method,
				ok: false,
				error,
				code,
			});
			const ghost = viewer("ghost");
			ghost.take();
			devices.message(ghost, "nope");
			say(ghost, { id: 1 });
			say(ghost, { id: 2, method: 5 });
			say(ghost, { id: 3, method: "probe" });
			say(ghost, { method: "probe" });
			expect(ghost.take()).toEqual([
				failed(null, "", "Invalid JSON object", 400),
				failed(1, "", "method is required", 400),
				failed(2, "", "method is required", 400),
				failed(3, "probe", "device offline", 503),
				failed(null, "probe", "device offline", 503),
			]);
		});

		test("has its request forwarded under a server id and the response returned under its own", () => {
			const a = device("a");
			const v = viewer("a");
			v.take();

			say(v, { id: "mine", method: "probe", params: { x: 1 }, timeoutMs: 5 });
			const [forwarded] = a.take();
			expect(forwarded).toEqual({
				id: expect.any(Number),
				method: "probe",
				params: { x: 1 },
			});

			say(a, {
				type: "response",
				id: forwarded.id,
				method: "probe",
				ok: true,
				result: { y: 2 },
			});
			expect(v.take()).toEqual([
				{
					type: "response",
					id: "mine",
					method: "probe",
					ok: true,
					result: { y: 2 },
				},
			]);

			// A second answer, and an answer to nothing, go nowhere.
			say(a, { type: "response", id: forwarded.id, ok: true });
			say(a, { type: "response", id: "1", ok: true });
			expect(v.take()).toEqual([]);
		});

		test("gets a 504 when the device does not answer in 20 s, or in the time it asked for up to 15 min", () => {
			const a = device("a");
			const v = viewer("a");
			v.take();
			const timedOut = (id: string) => ({
				type: "response",
				id,
				method: "scan",
				ok: false,
				error: "device did not respond",
				code: 504,
			});

			say(v, { id: "default", method: "scan" });
			say(v, { id: "zero", method: "scan", timeoutMs: 0 });
			say(v, { id: "text", method: "scan", timeoutMs: "60000" });
			say(v, { id: "minute", method: "scan", timeoutMs: 60_000 });
			say(v, { id: "hour", method: "scan", timeoutMs: 60 * 60_000 });
			jest.advanceTimersByTime(19_999);
			expect(v.take()).toEqual([]);
			jest.advanceTimersByTime(1);
			expect(v.take()).toEqual([
				timedOut("default"),
				timedOut("zero"),
				timedOut("text"),
			]);
			jest.advanceTimersByTime(40_000);
			expect(v.take()).toEqual([timedOut("minute")]);
			jest.advanceTimersByTime(14 * 60_000 - 1);
			expect(v.take()).toEqual([]);
			jest.advanceTimersByTime(1);
			expect(v.take()).toEqual([timedOut("hour")]);

			// A late answer is dropped.
			for (const frame of a.take())
				say(a, { type: "response", id: frame.id, ok: true });
			expect(v.take()).toEqual([]);
		});

		test("clearing the log empties the cached log once the device confirms", () => {
			const a = device("a");
			const v = viewer("a");
			v.take();
			take();

			say(v, { id: 1, method: "log.clear" });
			say(a, {
				type: "response",
				id: a.take()[0].id,
				method: "log.clear",
				ok: false,
			});
			expect(take()).toEqual([]);
			expect(viewer("a").take()[1].data).toMatchObject({
				entries: [{ message: "Device online (10.0.0.1)" }],
			});

			say(v, { id: 2, method: "log.clear" });
			say(a, {
				type: "response",
				id: a.take()[0].id,
				method: "log.clear",
				ok: true,
			});
			expect(take()).toEqual([
				{
					topic: "viewers:a",
					frame: {
						type: "event",
						event: "log",
						data: { reset: true, cleared: true, entries: [] },
					},
				},
			]);
			expect(viewer("a").take()[1].data).toEqual({ reset: true, entries: [] });
		});

		test("that leaves takes its pending requests with it; a device that leaves fails them", () => {
			const a = device("a");
			const staying = viewer("a");
			const leaving = viewer("a");
			staying.take();
			leaving.take();
			say(staying, { id: "s", method: "hold" });
			say(leaving, { id: "l", method: "hold" });

			devices.close(leaving, 1000, "");
			devices.close(a, 1006, "");
			expect(leaving.take()).toEqual([]);
			expect(staying.take()).toEqual([
				{
					type: "response",
					id: "s",
					method: "hold",
					ok: false,
					error: "device disconnected",
					code: 503,
				},
			]);
		});
	});

	describe("a device request", () => {
		test("for the device list is answered with its own project's devices", () => {
			const a = device("a", "P");
			device("b", "Q");
			say(a, { type: "request", id: 7, method: "devices.list" });
			expect(a.take()).toEqual([
				{
					type: "response",
					id: 7,
					method: "devices.list",
					ok: true,
					result: devices.summaries("P"),
				},
			]);
			expect(devices.summaries("P").map((d) => d.id)).toEqual(["a"]);
		});

		test("for another device is forwarded and answered over the asking socket", () => {
			const a = device("a");
			const c = device("c");
			say(c, {
				type: "request",
				id: 11,
				method: "probe",
				target: "a",
				params: [1],
			});
			const [forwarded] = a.take();
			// Params that are not an object are replaced by an empty one.
			expect(forwarded).toEqual({
				id: expect.any(Number),
				method: "probe",
				params: {},
			});
			say(a, { type: "response", id: forwarded.id, method: "probe", ok: true });
			expect(c.take()).toEqual([
				{ type: "response", id: 11, method: "probe", ok: true },
			]);
		});

		test("without a reachable target is a 503; without an id or a method it is dropped", () => {
			const c = device("c");
			say(c, { type: "request", id: 1, method: "probe" });
			say(c, { type: "request", id: 2, method: "probe", target: "gone" });
			say(c, { type: "request", method: "probe", target: "c" });
			say(c, { type: "request", id: 3 });
			const offline = (id: number) => ({
				type: "response",
				id,
				method: "probe",
				ok: false,
				error: "device offline",
				code: 503,
			});
			expect(c.take()).toEqual([offline(1), offline(2)]);
		});
	});

	describe("the device list feed", () => {
		test("is published at once for a connect, a disconnect and an identity change", () => {
			const a = device("a");
			expect(lists()).toEqual(["devices:P [a]"]);
			say(a, { type: "hello", id: "a", hostname: "relay-1" });
			expect(lists()).toEqual(["devices:P [a]"]);
			devices.close(a, 1000, "bye");
			const frames = take();
			expect(
				frames.map(({ topic, frame }) => `${topic} ${frame.event}`),
			).toEqual([
				"viewers:a device",
				"viewers:a log",
				"devices:P devices.changed",
			]);
			expect(frames[0].frame.data).toMatchObject({ online: false });
			expect(frames[1].frame.data).toMatchObject({
				entries: [{ level: "warn", message: "Device offline (1000: bye)" }],
			});
		});

		test("is otherwise published at most once per two seconds, and only for a visible change", () => {
			const a = device("a");
			take();

			// Inside the tick of the connect's publish: held back.
			say(a, status({ summary: { battery: 80 } }));
			expect(lists()).toEqual([]);

			tick();
			say(a, status({ summary: { battery: 80 } }));
			expect(lists()).toEqual(["devices:P [a]"]);

			// The times of a status are not a visible change.
			tick();
			say(a, status({ summary: { battery: 80 } }));
			expect(lists()).toEqual([]);

			say(a, status({ summary: { battery: 79 } }));
			expect(lists()).toEqual(["devices:P [a]"]);
			expect(devices.summaries("P")[0]).toMatchObject({ battery: 79 });
		});

		test("carries a project's devices only, online first, and leaves other projects alone", () => {
			const a = device("a", "P");
			device("c", "P");
			device("b", "Q");
			take();

			devices.close(a, 1006, "");
			expect(lists()).toEqual(["devices:P [c,a]"]);

			tick();
			say(device("b2", "Q"), status());
			expect(lists()).toEqual(["devices:Q [b,b2]"]);
			expect(devices.summaries("nope")).toEqual([]);
		});

		test("is not re-published by the slow pass while only the times changed", () => {
			const a = device("a");
			devices.startMaintenance();
			take();
			jest.advanceTimersByTime(29_000);
			say(a, { type: "event", event: "tick" });
			jest.advanceTimersByTime(1_000);
			expect(lists()).toEqual([]);
		});
	});

	describe("connection upkeep", () => {
		test("a new connection of a device replaces the old one", () => {
			const first = device("a");
			const second = device("a");
			expect(first.closed).toBe("4001 replaced by a new connection");
			take();

			// The replaced socket's own close and frames no longer count.
			devices.close(first, 4001, "replaced by a new connection");
			say(first, status());
			expect(take()).toEqual([]);
			expect(devices.summaries("P")[0].online).toBe(true);

			say(second, { type: "event", event: "tick" });
			expect(events()).toEqual(["viewers:a tick"]);
		});

		test("a device silent for five minutes is removed, connected or not", () => {
			const a = device("a");
			const b = device("b");
			devices.startMaintenance();
			devices.close(a, 1006, "");
			take();

			jest.advanceTimersByTime(4 * 60_000);
			say(b, { type: "event", event: "tick" });
			jest.advanceTimersByTime(90_000);
			// `a` went silent first: it is gone, the list is re-published.
			expect(devices.getDevice("a")).toBeUndefined();
			expect(lists().at(-1)).toBe("devices:P [b]");

			jest.advanceTimersByTime(5 * 60_000);
			expect(b.closed).toBe("4000 removed after inactivity");
			expect(devices.getDevice("b")).toBeUndefined();
			expect(devices.summaries("P")).toEqual([]);
		});
	});
});
