# led module

Drives the Pi board LEDs (blue / green) through their sysfs trigger files
(`/sys/class/leds/{blue,green}_led/trigger`). Runs on the Pi roles (`encoder`,
`ctrlink_relay`); on a box without board LEDs it stays inert and reports
`deps_none` in the Modules panel.

## Named states

| state            | blue                 | green               | red  | meaning                        |
| ---------------- | -------------------- | ------------------- | ---- | ------------------------------ |
| `systemStarted`  | `default-on` (solid) | `none`              | `on` | alive, not encoding / relaying |
| `encoderRunning` | `heartbeat` (blink)  | `default-on`        | `on` | the encoder is streaming       |
| `relayRunning`   | `default-on` (solid) | `heartbeat` (blink) | `on` | the relay is serving           |
| `idle`           | `none`               | `none`              | `on` | everything stopped             |

The module always (re)applies `systemStarted` on start — no state is
persisted across restarts.

## RPC

| method                | params        | returns                  |
| --------------------- | ------------- | ------------------------ |
| `led.setBlueTrigger`  | `{ trigger }` | `{ blue, green }`        |
| `led.setGreenTrigger` | `{ trigger }` | `{ blue, green }`        |
| `led.setState`        | `{ state }`   | `{ state, blue, green }` |
| `led.getStatus`       | —             | `{ blue, green }`        |

`trigger` is one of `none`, `default-on`, `heartbeat`; `state` one of the
named states above. Unknown values are rejected with the valid list.

## The `led.control` capability

Other modules (never by import — through the capability bus) drive the LEDs
by named state:

```ts
import type { LedControl } from "../../../shared/contracts/module_capabilities";

// The module may be absent (different role / operator disabled it) —
// gate on hasCapability so the caller keeps working either way.
if (core.hasCapability("led.control")) {
    core.requireCapability<LedControl>("led.control").setState(
        "encoderRunning",
    );
}
```

The encoder does exactly this on `stream.start` / `stream.stop`
(`encoderRunning` → `idle`), the ctrlink relay on its start/stop
(`relayRunning` → `idle`).

## Dashboard

Four buttons force a state directly: System started / Encoder running /
Relay running / Idle.
