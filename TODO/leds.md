# Handoff: LED Controller Module for `ctrlirl`

## 1. Goal

Add a new backend module `led` to the [`majklovec/ctrlirl`](https://github.com/majklovec/ctrlirl) codebase that:

1. Controls the blue and green system LEDs via Linux sysfs (`/sys/class/leds/{blue,green}_led/trigger`).
2. Exposes **named LED states** (e.g. `systemStarted`, `encoderRunning`, `relayRunning`, `idle`) as a stable API.
3. Provides a **capability** (`led.control`) so other modules (encoder, relay, …) can drive LEDs programmatically without knowing sysfs details.
4. Adds **dashboard actions** so an operator can force a state from the UI.

The user already supplied a working vanilla-JS `LedController` class (see `# LED Controller Class.txt` in the conversation). It should be ported to **TypeScript** and integrated using the module system's conventions.

---

## 2. ⚠️ Before you write any code

The module-system APIs referenced below (`BackendModule`, `ModuleCore`, `capability bus`, `dashboardActions`, `services.capabilities`) are **assumed from the shape of the previous draft**. **Read the actual code first** and reconcile. Specifically:

-   `client/backend/module_core.*` — how `bind`, `start`, `stop`, `dispatch`, `status` are actually declared.
-   `shared/contracts/backend_module.*` — the real `BackendModule` interface, `DashboardAction` shape, `ModuleStartContext`.
-   `shared/capabilities.*` (or equivalent) — how modules consume capabilities (`requireCapability`, service registry, or similar).
-   An existing simple module (e.g. `modems`, `network`) — copy its layout and naming conventions exactly.
-   How module settings/configuration are stored (previous draft assumed `core.state.settings.modules[id]`).
-   Where `dashboardActions` are declared, and the shape of `method` / `params` (are they `{ id, label, icon, method, params }`? do they support confirmation?).

**Do not invent helpers.** If `requireString` / `oneOf` / `ApiError` from `shared/params` don't exist, use whatever the codebase already provides.

---

## 3. Files to create

```
client/modules/led/
├── led-controller.ts    # sysfs wrapper (ported from provided JS)
└── backend.ts           # module registration
```

Optionally:

```
client/modules/led/index.ts          # if other modules import types
client/modules/led/README.md         # short usage doc (nice to have)
```

---

## 4. `led-controller.ts`

Port the provided class **verbatim in behavior** to TypeScript:

-   Keep `VALID_TRIGGERS = ["none", "default-on", "heartbeat"]` as a `const` tuple, export it, and derive `export type LedTrigger`.
-   Constructor accepts `{ basePath?: string }`, default `"/sys/class/leds"`.
-   Getters/setters for `blue` / `green` — identical semantics to the JS version (including the `[active]` bracket parsing in `read`).
-   Preserve all error messages so operators get the same hints (`are you running as root?`).
-   Use `node:fs` (`readFileSync`, `writeFileSync`, `existsSync`). Do **not** convert to async — sysfs writes are instantaneous and the original API is sync.

Export a typed surface:

```ts
export type LedColor = "blue" | "green";
export type LedTrigger = "none" | "default-on" | "heartbeat";
export { VALID_TRIGGERS };
export class LedController {
    /* ... */
}
```

---

## 5. `backend.ts` — module registration

### 5.1 Named states (source of truth)

Define these once, export them so tests and docs can reference the same object:

```ts
export const LED_STATES = {
    systemStarted: { blue: "default-on", green: "none" },
    encoderRunning: { blue: "heartbeat", green: "default-on" },
    relayRunning: { blue: "default-on", green: "heartbeat" },
    idle: { blue: "none", green: "none" },
} as const;

export type LedState = keyof typeof LED_STATES;
```

Rationale: `systemStarted` = solid blue (alive, not encoding), `encoderRunning` = blue blinking + green solid, `relayRunning` = blue solid + green blinking, `idle` = both off. **Adjust if the user or upstream has preferences** — flag this back if unclear.

### 5.2 RPC methods

Expose these methods via `dispatch` (names are stable, do not rename without a note):

| Method                | Params                    | Returns                  |
| --------------------- | ------------------------- | ------------------------ |
| `led.setBlueTrigger`  | `{ trigger: LedTrigger }` | `{ blue, green }`        |
| `led.setGreenTrigger` | `{ trigger: LedTrigger }` | `{ blue, green }`        |
| `led.setState`        | `{ state: LedState }`     | `{ state, blue, green }` |
| `led.getStatus`       | –                         | `{ blue, green }`        |

Validation:

-   Reject unknown triggers with a 400-class error listing valid values.
-   Reject unknown states with a 400-class error listing valid states.
-   Wrap sysfs failures (permissions, missing files) in a clear error including the path — the class already does this.

### 5.3 Capability: `led.control`

Expose a capability that other modules consume. Suggested shape (adapt to the real bus):

```ts
{
  setBlueTrigger(trigger: LedTrigger): void,
  setGreenTrigger(trigger: LedTrigger): void,
  setState(state: LedState): void,
  getStatus(): { blue: string; green: string }
}
```

The capability must be **synchronous** to keep call sites in other modules simple. Validate inputs the same way as RPC.

### 5.4 Dashboard actions

Register four actions that call `led.setState`:

| id                     | label           | state            |
| ---------------------- | --------------- | ---------------- |
| `state.systemStarted`  | System started  | `systemStarted`  |
| `state.encoderRunning` | Encoder running | `encoderRunning` |
| `state.relayRunning`   | Relay running   | `relayRunning`   |
| `state.idle`           | Idle            | `idle`           |

Match the real `DashboardAction` schema (icon field name, whether `params` is allowed inline — adjust if the codebase requires a separate handler).

### 5.5 Lifecycle

-   `bind(core)`: instantiate `LedController` using `basePath` from module config if present, else default.
-   `start(ctx)`: apply `systemStarted` state. **Wrap in try/catch and log a warning** if sysfs is missing — the module must start on a dev machine / CI without `/sys/class/leds`.
-   `stop()`: attempt to set both LEDs to `none`, swallow errors.
-   `status()`: return current triggers; on error return `{ blue: "unknown", green: "unknown" }` (never throw from `status`).
-   `dispatch(method, params)`: switch over the four methods above.

---

## 6. Integration

### 6.1 Role registration

Add `"led"` to the `modules` array in the role(s) that should have it. Start with the encoder role (find the actual role JSON in the repo — likely `client/roles/*/role.json` or a config under `deploy/`). Confirm with the user whether it belongs in **all** roles or only Pi-based ones (encoder/relay), since it requires the `blue_led` / `green_led` sysfs entries to exist.

### 6.2 Wiring other modules to the capability

Show a **minimal example** in the module README (and possibly wire one real call) of how `encoder` (or `relay`) would do:

```ts
const led = core.capabilities.get("led.control");
led?.setState("encoderRunning"); // on encoder start
led?.setState("idle"); // on encoder stop
```

Use the actual API — `requireCapability`, `core.capabilities.get`, or whatever the codebase exposes. **Prefer optional chaining** so encoder/relay keep working when the LED module is not loaded.

Do **not** modify encoder/relay behavior beyond the capability call sites unless the user asked for it; document the change in the PR description.

---

## 7. Testing

-   Unit-test `LedController` against a temp dir (`fs.mkdtempSync`) containing fake `blue_led/trigger` and `green_led/trigger` files.
    -   Reading parses `[active]` correctly.
    -   Writing a valid trigger updates the file.
    -   Writing an invalid trigger throws the expected message.
    -   Missing files throw the expected message.
-   Unit-test state transitions: `setState("encoderRunning")` writes `heartbeat` to blue and `default-on` to green.
-   Manual test on a Raspberry Pi (or equivalent): start module → blue solid, green off; call `led.setState("encoderRunning")` → blue blinks, green solid.

---

## 8. Acceptance criteria

-   [ ] Module registers, starts, and stops cleanly on a machine **without** `/sys/class/leds` (logs a warning, doesn't crash).
-   [ ] On a device with LEDs: start → `systemStarted` state applies.
-   [ ] All four RPC methods return the documented shape.
-   [ ] `led.setState` with a bad state returns a clear error listing valid states.
-   [ ] `led.control` capability is present and reachable from another module.
-   [ ] Dashboard shows four LED actions and they work.
-   [ ] No `any` in `led-controller.ts` public surface.
-   [ ] README shows the capability usage snippet.

---

## 9. Open questions for the user

Please confirm or flag back to the maintainer:

1. **State → trigger mapping.** The proposal above is a guess. Ask whether the user has preferred blink patterns.
2. **Role scope.** All roles, or Pi-only?
3. **Auto-integration.** Should encoder/relay automatically call `led.setState(...)` on start/stop, or should the LED module remain purely manual for now? (Recommend: wire it up, but keep calls optional-chained.)
4. **Persistence.** Should the last-set state be restored after module restart, or always reset to `systemStarted`? (Proposal: always reset — sysfs state doesn't survive reboot anyway.)

---

## 10. Deliverables

A single PR (or commit series) containing:

1. `client/modules/led/led-controller.ts`
2. `client/modules/led/backend.ts`
3. Role config update (one role, if approved)
4. Optional: encoder/relay capability call sites (if approved)
5. Unit tests
6. Short README under `client/modules/led/`

Include in the PR description: the final state→trigger table, which roles got the module, and how to test on-device.

# LED Controller Class

```js
// led-controller.js
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const VALID_TRIGGERS = ["none", "default-on", "heartbeat"];

export class LedController {
    /**
     * @param {Object} [opts]
     * @param {string} [opts.basePath="/sys/class/leds"] - LED sysfs root
     */
    constructor(opts = {}) {
        this.basePath = opts.basePath ?? "/sys/class/leds";
    }

    /** @returns {string} active trigger of the blue LED */
    get blue() {
        return this.#read("blue");
    }

    /** @param {"none"|"default-on"|"heartbeat"} trigger */
    set blue(trigger) {
        this.#write("blue", trigger);
    }

    /** @returns {string} active trigger of the green LED */
    get green() {
        return this.#read("green");
    }

    /** @param {"none"|"default-on"|"heartbeat"} trigger */
    set green(trigger) {
        this.#write("green", trigger);
    }

    // --- internals ---

    #path(color) {
        return `${this.basePath}/${color}_led/trigger`;
    }

    #read(color) {
        const path = this.#path(color);
        if (!existsSync(path))
            throw new Error(`LED trigger file not found: ${path}`);

        // sysfs lists triggers as "none default-on [heartbeat]" — active is bracketed.
        const text = readFileSync(path, "utf8");
        const match = text.match(/\[([^\]]+)\]/);
        return match ? match[1] : text.trim().split(/\s+/)[0] ?? "";
    }

    #write(color, trigger) {
        if (!VALID_TRIGGERS.includes(trigger)) {
            throw new Error(
                `Invalid trigger: ${trigger}. Must be one of: ${VALID_TRIGGERS.join(", ")}`,
            );
        }

        const path = this.#path(color);
        if (!existsSync(path))
            throw new Error(`LED trigger file not found: ${path}`);

        try {
            writeFileSync(path, trigger);
        } catch (err) {
            throw new Error(
                `Failed to write "${trigger}" to ${path}: ${err.message} ` +
                    `(are you running as root?)`,
            );
        }
    }
}
```

## Usage

```js
// main.js
import { LedController } from "./led-controller.js";

const leds = new LedController();

leds.blue = "heartbeat";
leds.green = "default-on";

console.log("Blue :", leds.blue); // heartbeat
console.log("Green:", leds.green); // default-on

leds.blue = "none";
leds.green = "none";
```
