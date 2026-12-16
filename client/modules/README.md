# Modules

Every capability is a self-contained module directory under one of the two
module roots (`shared/paths.ts` → `MODULE_ROOTS`), and the core
(`client/backend` + `client/frontend` + `server/backend` + `server/frontend` +
`shared/`) contains no module-specific code: it discovers, routes and renders
through the registration contracts, the registries and the capability bus. A
high-level tour lives in the [main README](../../README.md#modules); this file
is the reference: layout, registrations, discovery, persistence and the edge
cases.

## Layout

```
.
├── client/                   # the device process
│   ├── backend/              # device core (client.ts, state, module lifecycle, RPC)
│   ├── frontend/             # device web UI (index / setup / settings pages)
│   ├── roles/                # the roles: each declares the modules + capabilities it runs
│   │   ├── encoder/          #   role.json, icon.svg, diagram.svg, i18n/<lang>.json
│   │   ├── obs/
│   │   ├── broadcaster/
│   │   └── ctrlink_relay/
│   └── modules/              # device modules (run on the box; a module never names a role)
│       ├── README.md         # this file
│       ├── encoder/
│       ├── modems/
│       ├── ctrlink_relay/      # per-interface UDP relays (relay-box side)
│       ├── ctrlink_streamer/   # TUN virtual interface (encoder side)
│       ├── network/
│       ├── srtla/              # SRTLA source routing + uplinks file (encoder side)
│       ├── obs/
│       ├── broadcaster/
│       └── ssh/
├── server/                   # the control server
│   ├── core/                 # auth, routing, and the page registry
│   ├── shell/                # common web UI
│   └── pages/
│       ├── dashboards/modules/ # stats, chat, and deck widgets
│       └── overlays/
│           ├── backend/     # backend and schema registrations, page routes
│           ├── frontend/    # browser registration, page UI and its catalogs
│           ├── lib/         # shared element helpers and keys
│           └── elements/     # one directory per element, including templates and WebRTC
├── shared/                   # helpers, contracts, the UI kit (shared/ui), CSS, assets
└── generated/                # gitignored generated manifests / embedded assets
    ├── frontend-assets.ts
    ├── i18n.ts
    ├── roles.ts              # the role definitions (one import per client/roles/<id>/role.json)
    ├── role_icons.ts         # each role's pictogram (client/roles/<id>/icon.svg)
    ├── role_diagrams.ts      # each role's architecture diagram (client/roles/<id>/diagram.svg)
    ├── module_icons.ts       # each device module's pictogram (client/modules/<id>/icon.svg)
    ├── modules.backend.ts
    ├── modules.frontend.ts
    └── modules.settings.ts
```

The control server loads **both** roots (it validates dashboards against the
device modules' widgets and resolves their dashboard actions); the device
process loads both too but only starts the `kind: "device"` registrations
that its role runs.

A module ships:
-   `backend.ts` — default-exports a `BackendModule` (see
    [`shared/contracts/backend_module.ts`](../../shared/contracts/backend_module.ts)). Runs in Bun on
    the host: **no** mithril/DOM. It declares and parses its own CLI
    options as yargs options with an `env` fallback (`cli()` from
    `shared/args`), owns its persisted sections, validates its own RPC
    parameters (`shared/params`) and reaches the process only through the
    `core` bag it is handed.
-   `frontend.tsx` — optional (only modules with a device-page card, a
    dashboard widget or a setup step need one; a settings-only module like
    `ssh` ships none). Default-exports a `FrontendModule` /
    `ChannelWidgetModule` (see
    [`shared/contracts/frontend_module.ts`](../../shared/contracts/frontend_module.ts)),
    or an array of them. Runs in the browser; **no** backend imports.
-   `types.ts` — the module's own types, including its wire shapes (status
    fragment, method results, events). It may import core-owned _types_
    (`ModuleCore` from `client/backend/module_core`, the core
    wire vocabulary in `shared/contracts/wire`: `Status`, `DeviceSummary`, `SetupInfo`,
    `Settings`); it must not import another module. Cross-module services use
    named runtime capabilities; consumers type only the capability surface
    they need, without importing provider types.
-   `styles.css` — scoped under `.mod-<id>` (device card) or `.dash-card`
    (dashboard widget); side-effect-imported by `frontend.tsx` /
    `settings.tsx`.
-   `icon.svg` — a 24×24 outline pictogram (the same format as a role's
    `icon.svg`), emitted to `generated/module_icons.ts` and rendered through
    `moduleIcon()` (`shared/ui/module_icon.ts`): the device Modules panel
    rows, the setup wizard's optional-module selection and the device Card
    heads (via the `Card` `icon` prop).
-   optional `settings.tsx` — a settings-page card (`ModuleDef`, see
    `shared/contracts/frontend_module.ts`).
-   optional `services` — the capability names the module registers (via the
    bus) and the capability names it resolves; the roles use these to validate
    their `provides`/`requires.capabilities` (see [Roles](#roles)).
-   optional `log.ts` — the module's log wording, imported by both sides.
-   optional `i18n/<lang>.json` — the module's translations (one file per
    supported language, same keys in each). They are merged over the core
    catalog (`i18n/<lang>.json`) at runtime and served to the browser as one
    `/i18n/<lang>.json`; keys must be unique across the core and the modules
    (`test/i18n.test.ts` pins both).
-   optional `pages/*.html` — module-owned page entry points, bundled with the
    shared frontend assets and served at the paths the backend declares in
    `pages`.
-   optional `overlay_schema.ts` + `overlay_elements.tsx` — overlay element
    plugins for the OBS overlay editor (the environment-free schema and the
    browser half); see [docs/overlays.md](../../docs/overlays.md#adding-a-new-element-type).
    A directory may contribute only these (no `backend.ts`), like
    `server/pages/overlays/elements/templates/`.
-   any number of private helpers (`switcher_engine.ts`, `routing.ts`, …).

Modules may import the dependency-free helpers in `shared/` (`args`, `params`,
`i18n`, `util`, `validate`, `log_messages`, `types`, `obs/client`). They must not
import `client/backend/*` (except the `ModuleCore` type) nor `shared/ui/*`
beyond the contracts, components, store, i18n and util helpers a card needs.

## The backend contract (`BackendModule`)

| field                              | purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind`, `id`, `title`              | identity (`id` = directory name; `kind` is `device` or `widget`)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `requireEnabled?`                  | reject the methods (409) while the slice is disabled                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `configKey?`                       | key of the slice under `settings.modules` (default `id`)                                                                                                                                                                                                                                                                                                                                                                                                        |
| `legacyConfigKeys?`                | former slice keys of a renamed module; a stored legacy slice is adopted under `configKey` on load                                                                                                                                                                                                                                                                                                                                                                    |
| `configDefaults?`                  | defaults of the slice, deep-merged under the stored values at every load (new fields backfill, stored values win)                                                                                                                                                                                                                                                                                                                                                                                         |
| `secretFields?`                    | slice fields the status masks as `{ configured }`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `methods`, `events`                | the RPC methods it answers and the events it emits (frozen API names)                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `dispatch(method, params)`         | handle one call: validate `params` (throw `ApiError` from `shared/params`), act, return the result                                                                                                                                                                                                                                                                                                                                                                                                        |
| `log?`                             | log wording (`methods`, `reads`, `sections`, `labels`) merged into `shared/log_messages`; a method listed in `methods` is recorded in the event log and its response carries `logged: true`                                                                                                                                                                                                                                                                                                                |
| `dependencies?`                    | ids that must `start()` first; also orders status, resume and stop (reverse)                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `bind?(core)`                      | receive the process bag at discovery, before start (a disabled module is still bound, so lazy objects can report "stopped")                                                                                                                                                                                                                                                                                                                                                                               |
| `start({config, emit, log, core})` | bring the module up; `config` is its slice                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `stop()`                           | tear down (a no-op for a module that never started)                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `resume?()`                        | autostart: resume the last saved run; `true` when something is running                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `status?()`                        | fragment deep-merged into the `status` payload; persisted bits go under `state`, device-list fields under `summary`                                                                                                                                                                                                                                                                                                                                                                                       |
| `settings?()`, `setupInfo?()`      | fields merged into `settings.get` / `setup.get`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `setup?(params, role)`             | first-run wizard: validate the module's answers and return the apply step; nothing is applied until every module validated                                                                                                                                                                                                                                                                                                                                                                                |
| `configure?(config, slice)`        | apply a `modules.configure` payload to the slice (default: only `enabled`); the module is restarted afterwards                                                                                                                                                                                                                                                                                                                                                                                            |
| `pages?`                           | `{ match: RegExp, page }[]` — the device-relative paths that serve `pages/<page>.html` (the control server mirrors them under `/d/<id>/`)                                                                                                                                                                                                                                                                                                                                                                 |
| `dashboardWidgets?`                | dashboard widget types with their default grid size (the server validates dashboards against them); a widget may declare `configFields` and a `validateConfig(config, context)` hook for a server-validated config, and `fleet: true` for a widget offered once that names its devices in that config instead of binding to one                                                                                                                                                                           |
| `dashboardActions?`                | operator actions offered to the dashboard **Buttons** widget: `{ id, label, icon?, method, params?, confirm?, roles? }[]` — `method` must be one of `methods`. May instead be a `status => …` factory for actions that depend on live device state (e.g. one button per OBS audio source); the registry resolves it against the freshest status. The control server merges the enabled modules' actions into the device's cached status as `status.actions` (see [Dashboard actions](#dashboard-actions)) |
| `services?.capabilities`           | `{ "<name>": impl }` offered to other modules over the bus                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `hub?`                             | channel-widget hub (`widgetType`, `snapshotKey`, `defaultSize`, `configFields`, `channelSpec`, `create`)                                                                                                                                                                                                                                                                                                                                                                                                  |

### The process bag (`ModuleCore`)

`core.config` (`argv`, `DRY_RUN`, `LOG_FILE`, `ROLE`),
`core.role()` (effective role), `core.state` (`settings`, `autostart`, `data`),
`saveState`, `notifyStateChange` (status broadcast without a save),
`onStateChange`, `moduleEnabled(id)`, `cancelAutostart()`, `logEvent`, `run`,
`writeFileAtomic`, `Supervisor`, `requireCapability` / `hasCapability`,
`listDevices` / `requestDevice` (control-server mediated).

### Persistence

`config.json` = the core keys (`uuid`, `hostname`, `role`, `remoteUrl`,
`remoteToken`, `color`, `language`, `autostart`, `modules`) plus every other
top-level key verbatim as a module section in `core.state.data`. A module reads
and mutates its own sections (`data.encoder`, `data.network`, …)
and calls `core.saveState()`; runtime state (pids, counters) stays in module
variables. The per-module settings slices (`settings.modules[<configKey>]`)
are seeded from the role's module list (a module is `enabled` by default when
the role lists it with `enabled: "on"` or `"optional-on"`, see
[Roles](#roles)) + `configDefaults`
when setup completes and backfilled at every load.

### Optional modules

A module a role lists with `enabled: "optional-off"` is **optional**: it is
seeded `enabled: false` and only starts when the user turns it on (Modules
panel / `modules.configure`, or the setup wizard). The lifecycle is
`configureModule(id, {enabled, config})` in
[`client/backend/modules.ts`](../backend/modules.ts):

-   **Dependencies first** — an optional module that declares `dependencies`
    (e.g. `streamdeck` → `network`) is started only when its deps are already
    running; toggling it on re-applies (`stop` + `start`) the module.
-   **Config is validated & stored** — `validateModuleConfig(id, fields, data)`
    (a module's `configFields` + `configSchema`) is the single source of truth
    shared by the setup wizard, the Modules panel and `configureModule`.
    `configDefaults(role)` seeds the slice when a role's setup completes so a
    form has something to show.
-   **Dependencies you cannot satisfy** — the module still enables; the panel
    shows `checkDependencies(role)` (a `deps_ok` state, `deps_none` /
    `deps_error` with an i18n `deps_*` message) and keeps `available()` false.
-   `moduleInfos()` is the read side for the panel: id, title, kind
    (`required` / `optional` / `available`), `enabled`, `state`, `available`,
    `dependencies`, `configFields`, plus `configSchema`, `checkDependencies`
    and `configure` (only when served by the live role).

### Pushes

`ctx.emit(event, data, opts?)` sends `{ type: "event", event, data, module }` to
every connected client. `opts.throttle` rate-limits the event per sink (the
control-server link uses `--remote-stats-interval`), `opts.retain` keeps the
last frame for replay to new connections (`retain: false` drops it), and
`opts.summary` carries device-list fields the control server merges into the
device entry (per module; send `{}` to clear them).

## The frontend contract

Cards, settings pages and widgets render with the shared UI kit —
[`shared/ui/README.md`](../../shared/ui/README.md) lists the components and
the rules (tokens, one API client, no raw `window.confirm`).

`FrontendModule` (device card): `kind: "device-card"`, `id`, `title`, `order`,
`available(status)`, `component(status)`, `defaultSize` / `minSize`, plus the
contributions the core pages compose — `dashboardWidgets`,
`deviceSummaryColumns`, `handleEvent(event, data, host)` and `log`.
First-run setup steps are exported separately from `setup.tsx` as an array of
`ModuleSetupStep`. The wizard includes them when the role enables the module
by default; it doesn't need to load the module's device card.
`ChannelWidgetModule` (dashboard widget): `kind: "widget"`, `widgetTypes`,
`defaultSize`, `configFields`, `body` / `badge`, `onFrame`.
`DashboardWidgetModule` (dashboard widgets without a device card):
`kind: "dashboard"`, `id`, `dashboardWidgets` (device-bound) and/or
`fleetWidgets` — a `FleetDashboardWidget` is offered once, names the devices
it drives in its config (`devicesFor(widget)`) and renders with a
`FleetDashboardContext` (`devices`, `link(deviceId)` → device, status, rpc);
the Buttons widget composes other modules' actions across devices this way.
Both widget shapes may bring their own config editor
(`configEditor(context, values)` + `configError`) instead of the generic
per-field form.

Core pages compose contributions; they contain no widget-type switches, no
module status fields and no imports from `modules/*`. Frontend modules talk to
each other through the per-connection `DeviceCard` capability API
(`host.provideCapability` / `host.getCapability`), never by import.

## Dashboard actions

The **Buttons** widget (`server/pages/dashboards/modules/deck/`) is a virtual StreamDeck: a grid of
buttons on the dashboard, each firing one RPC method of one module on the
device it names — one widget (offered once per dashboard) can drive any number
of the user's devices. The widget never names a module — it reads each
device's **action catalogue** off `status.actions`, which the control server
merges from the registrations of every module that is enabled on that device
and which its role runs (`server/backend/devices/device_registry.ts` →
`dashboardActionsFor` in `shared/registry.ts`).

Declare actions on the backend registration; nothing else is needed:

```ts
// modules/<id>/backend.ts
const registration: BackendModule<ModuleCore> = {
	kind: "device",
	id: "encoder",
	// …
	methods: ["encoder.stop", "encoder.bitrate" /* … */],
	dashboardActions: [
		// id: unique within the module (the widget stores "<module>.<id>")
		// label: an i18n key from modules/<id>/i18n/*.json (or plain text)
		// method: one of `methods` (the registry rejects anything else at load)
		{
			id: "stop",
			label: "act.encoder.stop",
			icon: "⏹",
			method: "encoder.stop",
			confirm: true,
		},
		{
			id: "bitrate-low",
			label: "act.encoder.bitrate_low",
			icon: "▽",
			method: "encoder.bitrate",
			params: { maxBitrate: 1500 },
		},
	],
};
```

-   `params` are the defaults a press sends; the operator can override or
    complete them per button in the widget's settings (`paramsOverride` wins),
    so a method that needs operator-specific input (`encoder.start` needs
    `pipeline`, `host`, `port`) can still be a button.
-   `confirm: true` asks before firing.
-   An action is offered only when the device's role runs its module — the
    role's own `requires` decides, the module never names a role. There is no
    user-level role model beyond device ownership — a dashboard only ever
    shows the user's own devices.
-   An action whose module gets disabled disappears from the catalogue on the
    next status; the widget shows such buttons (and buttons of a device that
    is no longer the user's) as unavailable and refuses to fire them. A
    dashboard save keeps them; creating a dashboard with unknown actions or
    foreign devices is rejected.

A `dashboardActions` factory is an alternative to a fixed list, for actions
that depend on the device's live state. The registry calls it with the device's
`status` on every status push, so the result tracks the device:

```ts
// client/modules/obs/backend.ts — one mute button per live audio source
dashboardActions: (status) => [
	{ id: "stream-start", label: "act.obs.stream_start", icon: "▶", method: "obs.request", params: { requestType: "StartStream" } },
	// …
	...status.obs.audioSources.map((s) => ({
		id: `mute:${s.name}`,
		label: s.name, // a raw source name; the widget's t() renders it verbatim
		icon: s.muted ? "🔊" : "🔇",
		method: "obs.request",
		params: { requestType: "SetInputMute", requestData: { inputName: s.name, inputMuted: !s.muted } },
	})),
],
```

The factory runs on the **control server** (which never starts the device
module), so it must read the source list off `status` — the module publishes it
from `status()` (a module's `status()` fragments land at the top level of the
status). Return `[]` to hide a module from the catalogue for a given status.

## Discovery (the core names no module)

-   **Backend** — `shared/registry.ts` `readdirSync`s every module root, imports each
    `backend.ts` default export and validates it structurally (a malformed
    registration fails the boot with the module id). Compiled binaries use the
    generated `generated/modules.backend.ts` manifest instead.
-   **Frontend** — `scripts/gen_modules.ts` writes `generated/modules.frontend.ts`
    for device registrations, `generated/widgets.frontend.ts` for server widget
    registrations, `generated/modules.setup.ts` for first-run steps, and
    `generated/modules.settings.ts` for settings cards.
    Dashboards load both frontend registries to compose device and server
    widgets; device pages do not load the server widget registry. Discovery
    uses static imports generated by `predev` / `gen:modules`, not a runtime Glob.

`test/registries.test.ts` pins the boundary: the core must not import from
`modules/<id>/`, the registries must discover through the manifests, and the
frontend pages must stay free of module feature branches.

## Capabilities

| name                | provider | consumers       | shape                                                                      |
| ------------------- | -------- | --------------- | -------------------------------------------------------------------------- |
| `network.interfaces`| network  | srtla, ctrlink_relay   | `{ list(), detect(), selected(), migrateSelection(), onChanged(), onReconcile(), onSelfGeneratedEvent(), ensureMonitoring() }` |
| `network.uplinks`   | srtla    | encoder, ctrlink_streamer | `{ file(), ensure(), onChanged(), add(), remove(), list() }` |

Capabilities are looked up by name; providers and consumers remain isolated
and depend only on the runtime methods they use.

## Roles

A **role** is a named device profile (the setup wizard's "what is this box?"
choice) — a `relay`, `encoder`, `obs`, `broadcaster` or `ctrlink_relay`. Roles
own the knowledge of *which modules run on them and which capabilities those
modules consume and register*; a **module never names a role**. Roles live in
`client/roles/<id>/`, one directory per role:

-   `role.json` — a `RoleDefinition` (see `shared/contracts/roles.ts`)
-   `icon.svg` — the role's pictogram (rendered on role tags, the setup wizard
    and the device list)
-   `diagram.svg` — the role's architecture diagram (shown in the setup wizard)
-   `i18n/<lang>.json` — the `role.<id>` + `setup.role.<id>_tag` strings

A `RoleDefinition` declares:

-   `requires.modules` — one entry per module this role runs:
    `{ "name": "<module id>", "enabled": "on" | "optional-on" | "optional-off" }`.
    `on` — required, enabled by default, the operator cannot disable it;
    `optional-on` — enabled by default but the operator may disable it from
    the Modules panel (e.g. `ssh`, `speedtest`, `systeminfo` on `encoder`);
    `optional-off` — starts disabled (opt-in). Slices of the enabled-by-default
    modules seed `enabled: true` on a fresh device.
-   `requires.capabilities` — the capability names the role's modules
    `services.consumes`; validated to equal the sorted union of `consumes`
    across the role's modules.
-   `provides.capabilities` — the capability names the role's modules
    register on the bus; validated to equal the sorted union of their
    `services.capabilities` keys.

Discovery and validation mirror the modules: `shared/registry.ts`
`discoverRoles()` imports each `client/roles/<id>/role.json` (a compiled binary
uses the generated `generated/roles.ts`), and `validateRole` fails the boot if
a role lists a module it doesn't provide, requires a module the role doesn't
run, or has capabilities that don't match. The manifest generator also emits
`generated/role_icons.ts` and `generated/role_diagrams.ts` keyed by role id.

Frontend gating is the inverse of the old "module lists its roles": a module
gates its own card / widgets / columns / settings with
`roleServes(role, "<its own id>")` from `shared/ui/role_view.ts` — "does the
live role run me?" — so no module file names a role (pinned by
`test/boundaries.test.ts`).

## Ordering

`resolveOrder` (in `shared/registry.ts`) topologically sorts modules by their
`dependencies` (cycle-safe; ids visited alphabetically). Today: `network`
depends on `modems`, and `encoder`, `ctrlink_relay`, `ctrlink_streamer`,
`srtla` and `streamdeck` all depend on `network`. `startModules` /
`stopModules` (reverse) / `moduleStatuses` / autostart all iterate that order.

## Adding a module

1. `mkdir modules/<id>`; write `backend.ts` (default-export a `BackendModule`),
   optionally `frontend.tsx` (default-export a `FrontendModule`,
   `ChannelWidgetModule` or `DashboardWidgetModule` — only when the module
   has a device card, a dashboard widget or a setup step) and/or
   `settings.tsx` (a settings-page `ModuleDef`), plus `types.ts`,
   `styles.css`.
2. Declare `methods`, `events`, the hooks you need, `log` wording, `pages` /
   `dashboardWidgets` / `dashboardActions`, and `dependencies` if it must start
   after another module. For an **optional** module add `enabledByRole:
   Optional<boolean>` (its default-on flag per role), `configFields` (+
   `configSchema`/`configDefaults`/`checkDependencies`) and a `title` — see
   [Optional modules](#optional-modules). A module never names a role; to make
   it run on a role, add a `{ "name": "<id>", "enabled": "..." }` entry to that
   role's `requires.modules` in `client/roles/<role>/role.json` (see
   [Roles](#roles)).
3. Put the module's translations in `modules/<id>/i18n/<lang>.json` (all
   languages in `shared/languages.ts`) and its wire types in `types.ts`.
4. **No core edits** — the backend scan picks up the module, and `predev`
   regenerates the modules, roles, icons, diagrams and i18n manifests.

Module method and event names are frozen: renaming one is a breaking API
change.
