# Handoff: Implement Moblink Relay Acceptance in `ctrlink_streamer`

## 1. Objective

Modify the `ctrlink_streamer` module in the `ctrlirl` repository so that it can act as a **Moblink-compatible streamer**. Specifically, it must accept incoming connections from **Moblink relays** (e.g., `moblink-relay` from `datagutt/moblink-rust`), authenticate them using Moblink’s challenge–response protocol, accept `StartTunnel` requests, and forward UDP packets bidirectionally between the relay and a configured destination.

**Success means:** a stock `moblink-relay` binary can connect to the modified `ctrlink_streamer`, authenticate, start a tunnel, and UDP traffic flows in both directions.

---

## 2. Background & Context

- `ctrlink_streamer` is a TypeScript/Bun module located at:
  `client/modules/ctrlink_streamer/`
- Currently it implements ctrlirl’s **own** protocol (WebSocket + TUN interfaces + SRTLA uplink registration).
- We must **add** support for the Moblink protocol **without breaking** the existing ctrlirl functionality.
- The Moblink protocol is implemented in Rust at `datagutt/moblink-rust`. The relevant source files are:
    - `src/protocol.rs` – message definitions
    - `src/auth.rs` – authentication algorithm
    - `src/relay.rs` / `src/streamer.rs` – message flow and UDP forwarding logic
- The agent must **clone or fetch** these files to confirm exact message schemas and behaviour before writing code. The analysis below is based on that repository; always verify against the actual source.

---

## 3. Scope & Non-Goals

**In scope:**

- Adding a Moblink-compatible WebSocket listener to `ctrlink_streamer`.
- Implementing Moblink authentication (challenge–response).
- Implementing `StartTunnel` handling and UDP forwarding to a destination address/port.
- Handling multiple relays (one WebSocket connection = one relay; one tunnel per connection initially).
- Basic error handling and logging.
- Optional: mDNS advertisement (nice-to-have, but manual URL configuration is acceptable for first iteration).

**Out of scope:**

- Modifying `ctrlink_relay` (we only care about streamer accepting Moblink relays).
- Implementing Moblink relay-side logic.
- Changing ctrlirl’s existing protocol or TUN/SRTLA internals.
- Full production hardening (reconnect logic, multi-interface, status reporting) – can be follow-up.

---

## 4. Required Research (agent must do first)

Before coding, the agent **must** inspect:

1. **Moblink-rust source**:
    - `https://github.com/datagutt/moblink-rust/blob/main/src/protocol.rs`
    - `https://github.com/datagutt/moblink-rust/blob/main/src/auth.rs`
    - `https://github.com/datagutt/moblink-rust/blob/main/src/relay.rs`
    - `https://github.com/datagutt/moblink-rust/blob/main/src/streamer.rs`
    - `https://github.com/datagutt/moblink-rust/blob/main/src/udp.rs` (if present)
      Extract exact:
    - JSON field names (note `serde(rename_all = "camelCase")`).
    - Message enum variants and their payloads.
    - Auth algorithm byte-level operations.
    - `StartTunnel` request/response shapes.
    - How the streamer binds UDP and forwards packets.

2. **Existing `ctrlink_streamer` code**:
    - Identify its current WebSocket server setup (library, port config, routing).
    - Identify how to add a **separate** WebSocket endpoint or a **separate port** without interfering with the existing ctrlirl protocol.
    - Identify configuration mechanism (env vars, CLI args, config files) to add new settings.

3. **Bun/TypeScript crypto APIs**:
    - Confirm use of `crypto.subtle.digest('SHA-256', data)` and base64 encoding/decoding (`Buffer.from(...).toString('base64')`).
    - Confirm UDP socket API: Node’s `dgram` is available in Bun.

**Deliverable of research:** A short summary (in code comments or PR description) confirming the exact message schemas and auth steps.

---

## 5. High-Level Design

- **Isolate the Moblink listener**: Run a **second WebSocket server** on a configurable port (default `7778` or `0` for ephemeral) dedicated to Moblink relays. This avoids disturbing the existing ctrlirl WebSocket server.
    - Alternative: multiplex on the same server using a path (e.g., `/moblink`). Choose whichever is less invasive after inspecting the code.
- **State machine per WebSocket connection**:
    1. On connect: generate `challenge` and `salt`, send `Hello` message.
    2. Wait for `Identify`. Validate auth. If invalid, send error `MessageResponse` and close.
    3. Wait for `StartTunnelRequest`. Create UDP tunnel, respond with `StartTunnelResponseData` containing the bound local UDP port.
    4. Start UDP forwarding loop for that tunnel.
- **UDP tunnel**:
    - Bind a UDP socket (`dgram.createSocket('udp4')`) to `0.0.0.0:0` (ephemeral port).
    - On first packet from relay, record the relay’s `rinfo` (address, port).
    - Forward packets from relay to the destination `address:port` specified in `StartTunnelRequest`.
    - Forward packets from destination back to the recorded relay `rinfo`.
- **Multiple relays**: Support multiple concurrent WebSocket connections, each with its own tunnel state.
- **Configuration**: Add optional env vars or CLI flags:
    - `MOBLINK_ENABLED` (bool, default false)
    - `MOBLINK_WS_PORT` (number, default 7778)
    - Optionally `MOBLINK_PASSWORD` (string, default `"1234"`) – but note password is per-connection? In Moblink, the streamer has a fixed password. Use config.

---

## 6. Detailed Implementation Steps

### 6.1 Add configuration

- Inspect existing config system in `ctrlink_streamer`. Add:
    ```ts
    moblink?: {
      enabled: boolean;      // default false
      wsPort: number;        // default 7778
      password: string;      // default "1234"
    }
    ```
- Ensure the Moblink listener only starts if `enabled`.

### 6.2 Define Moblink protocol types

Create a new file, e.g., `client/modules/ctrlink_streamer/src/moblink/protocol.ts`. Define TypeScript types mirroring `moblink-rust/src/protocol.rs`.

**Exact schemas (verify against source):**

```ts
// All messages are JSON. Field names are camelCase.

export interface Authentication {
    challenge: string; // base64? verify
    salt: string; // base64? verify
}

export interface HelloMessage {
    type: "hello";
    apiVersion: string; // "1.0"
    authentication: Authentication;
}

export interface IdentifyMessage {
    type: "identify";
    id: string; // UUID
    name: string;
    authentication: string; // base64 hash
}

export interface StartTunnelRequest {
    type: "startTunnelRequest";
    address: string;
    port: number;
}

export interface StartTunnelResponseData {
    port: number;
}

export interface MessageResponse {
    type: "messageResponse";
    result: "ok" | "error";
    error?: string; // e.g., "wrongPassword"
    data?: any; // e.g., StartTunnelResponseData for ok
}

// Add other message types as needed: Ping, Pong, etc.
```

**Important:** Confirm whether messages are wrapped in an envelope. In Moblink-rust, look for an enum like `Message` with variants. Adjust types accordingly. The agent must copy the exact serialization shape.

### 6.3 Implement authentication

Create `client/modules/ctrlink_streamer/src/moblink/auth.ts`.

**Algorithm (from `moblink-rust/src/auth.rs`):**

Given `password`, `salt` (base64 string), `challenge` (base64 string):

1. Decode `salt` and `challenge` from base64? **Verify:** in Rust, are they base64-encoded before hashing, or are they raw strings? Check the code. The Rust implementation likely does:
    - `let hash1 = sha256(password.as_bytes() + salt.as_bytes());`
    - `let hash1_b64 = base64::encode(hash1);`
    - `let hash2 = sha256(hash1_b64.as_bytes() + challenge.as_bytes());`
    - `let result = base64::encode(hash2);`
      But confirm exact order and encoding. The agent must replicate byte-for-byte.

**Pseudo-code (TypeScript/Bun):**

```ts
import { createHash } from "crypto"; // or use crypto.subtle

function sha256(data: Buffer): Buffer {
    return createHash("sha256").update(data).digest();
}

export function calculateAuthentication(
    password: string,
    salt: string,
    challenge: string,
): string {
    // Step 1
    const hash1 = sha256(Buffer.from(password + salt, "utf8"));
    const hash1B64 = hash1.toString("base64");
    // Step 2
    const hash2 = sha256(Buffer.from(hash1B64 + challenge, "utf8"));
    return hash2.toString("base64");
}
```

**Verify** with test vectors from Rust tests if available.

### 6.4 WebSocket handler

Create `client/modules/ctrlink_streamer/src/moblink/server.ts`.

**Per connection state machine:**

```ts
import { WebSocketServer } from "ws"; // or existing WS lib
import { dgram } from "dgram";

type State =
    | "awaitingIdentify"
    | "awaitingStartTunnel"
    | "tunnelActive"
    | "closed";

interface Tunnel {
    socket: dgram.Socket;
    localPort: number;
    destination: { address: string; port: number };
    relayEndpoint?: { address: string; port: number };
}

class MoblinkSession {
    state: State = "awaitingIdentify";
    challenge: string;
    salt: string;
    tunnel?: Tunnel;
    // ...
}
```

**On WebSocket connection:**

1. Generate `challenge` and `salt` as random 16/32 bytes, base64-encoded. **Verify** size in Rust (likely 32 bytes).
2. Send `HelloMessage` with `apiVersion: "1.0"` and `authentication: { challenge, salt }`.
3. Set state `awaitingIdentify`.

**On message (JSON parse):**

- **If `type === "identify"`** and state `awaitingIdentify`:
    - Compute expected auth using `calculateAuthentication(config.password, salt, challenge)`.
    - Compare to `msg.authentication` (constant-time comparison recommended).
    - If mismatch:
        - Send `MessageResponse { type: "messageResponse", result: "error", error: "wrongPassword" }`
        - Close connection.
    - If match:
        - Store relay `id` and `name` for logging.
        - Set state `awaitingStartTunnel`.
        - **Do not** send an explicit success response unless Moblink-rust expects one. Check `relay.rs`: after sending `Identify`, does it wait for a response before sending `StartTunnel`? If it waits, send `MessageResponse { result: "ok" }` (with no data). If it doesn't wait, do not send. **Agent must verify this.**
- **If `type === "startTunnelRequest"`** and state `awaitingStartTunnel`:
    - Extract `address` and `port` (destination).
    - Create UDP socket:
        ```ts
        const socket = dgram.createSocket("udp4");
        socket.bind(0, "0.0.0.0", () => {
            const localPort = socket.address().port;
            // send response
            const response: MessageResponse = {
                type: "messageResponse",
                result: "ok",
                data: { port: localPort },
            };
            ws.send(JSON.stringify(response));
            // set up forwarding
        });
        ```
    - Set state `tunnelActive`.
    - On `socket.on("message", (msg, rinfo) => { ... })`:
        - If `rinfo` is the relay (first packet or matches stored `relayEndpoint`), store `relayEndpoint = rinfo` if not set, then `socket.send(msg, destination.port, destination.address)`.
        - Else (packet from destination), if `relayEndpoint` exists, `socket.send(msg, relayEndpoint.port, relayEndpoint.address)`.
    - **Note:** This simple logic assumes only two endpoints. If the streamer has multiple destinations or needs more complex routing, adjust. But for basic Moblink, this is sufficient.
- **Other message types**: Handle `ping`/`pong` if present; otherwise log and ignore.

**On close:** Close UDP socket if open.

### 6.5 Error handling & logging

- Use existing logging framework in `ctrlink_streamer`.
- Log connection events, auth failures, tunnel creation, and UDP errors.
- On WebSocket error, close tunnel socket.
- On UDP socket error, log and close connection if severe.

### 6.6 mDNS (optional, if time permits)

If mDNS advertisement is desired:

- Use a library like `bonjour-service` or implement minimal mDNS.
- Advertise a service type matching Moblink. **Agent must inspect `moblink-rust` for the mDNS service type** (likely `_moblink._tcp` or similar). Add to `README` that mDNS is optional.

---

## 7. Testing Plan

1. **Unit tests** for auth:
    - Use test vectors from `moblink-rust/src/auth.rs` tests, if any.
    - Test that known password/salt/challenge produce expected hash.

2. **Integration test** with real `moblink-relay`:
    - Build `moblink-relay` from Rust repo (`cargo build --release`).
    - Start modified `ctrlink_streamer` with Moblink enabled (e.g., port 7778).
    - Run:
        ```bash
        ./target/release/moblink-relay \
          --name "TestRelay" \
          --id "00000000-0000-0000-0000-000000000001" \
          --streamer-url ws://127.0.0.1:7778 \
          --password "1234" \
          --bind-address 127.0.0.1 \
          --log-level debug
        ```
    - Observe logs: relay should receive `Hello`, send `Identify`, streamer should validate, relay should send `StartTunnelRequest`, streamer should respond with port, then relay should start sending UDP.
    - To verify UDP forwarding, run a simple UDP echo server on the destination address/port and send traffic through the tunnel. For example, set `--destination-address 127.0.0.1 --destination-port 9999` in streamer (or whatever config maps to StartTunnel destination). Then use `nc -u -l 9999` to receive packets from relay’s test data. **Note:** `moblink-relay` doesn’t generate UDP traffic by itself; it forwards from a local source. The agent may need to craft a test that injects UDP into the relay’s local socket. Alternatively, use `moblink-streamer` from Rust as a reference and compare behaviour. For a basic smoke test, confirm that the tunnel is established and the streamer’s UDP socket is bound and receives at least one packet from the relay (the relay may send keepalives or test packets). Check Moblink-rust for any initial UDP packets.
    - **Better:** Run both `moblink-streamer` (Rust) and modified `ctrlink_streamer` side-by-side, connect the same `moblink-relay` to each, and compare logs and UDP flow using `tcpdump`.

3. **Regression test**: Ensure existing ctrlirl protocol still works (start ctrlirl relay/streamer pair and verify normal operation).

---

## 8. Acceptance Criteria

- [ ] Moblink listener can be enabled via config and starts on the configured port.
- [ ] A stock `moblink-relay` can connect, receive `Hello`, send `Identify`, and authenticate successfully.
- [ ] Wrong password results in a `MessageResponse` with `error: "wrongPassword"` and connection close.
- [ ] After successful auth, `StartTunnelRequest` is accepted and responded to with a valid `StartTunnelResponseData` containing a bound UDP port.
- [ ] UDP packets sent by the relay to that port are forwarded to the configured destination, and replies from the destination are forwarded back to the relay.
- [ ] Logs show clear connection and tunnel lifecycle events.
- [ ] Existing ctrlirl functionality is unaffected.
- [ ] Code compiles and passes linting/type checks.

---

## 9. Deliverables

- New/modified files under `client/modules/ctrlink_streamer/src/moblink/`:
    - `protocol.ts` – message types
    - `auth.ts` – authentication function
    - `server.ts` – WebSocket server and session state machine
    - `tunnel.ts` – UDP tunnel management (optional, can be in server.ts)
- Modifications to `ctrlink_streamer` entry point/config to start the Moblink listener when enabled.
- Updated `README` or config docs for new options.
- Tests (unit + integration instructions).
- A short PR description summarizing what was implemented and any deviations from the plan.

---

## 10. References

- Moblink-rust repository: `https://github.com/datagutt/moblink-rust`
    - Protocol: `src/protocol.rs`
    - Auth: `src/auth.rs`
    - Relay behaviour: `src/relay.rs`
    - Streamer behaviour: `src/streamer.rs`
- Ctrlirl repository: `https://github.com/majklovec/ctrlirl`
    - Target module: `client/modules/ctrlink_streamer/`

---

**Note to agent:** This handoff is a starting point. You **must** verify all message schemas, auth steps, and UDP forwarding semantics against the actual Moblink-rust source. Do not assume the above types are exact; adjust as needed. If you find discrepancies, document them and implement the correct behaviour.
