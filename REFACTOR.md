# REFACTOR — control server as pluggable page slices

Per `TODO/01-refactor.md`. The control server is now composed of
entity-agnostic core infrastructure plus pluggable page modules under
`server/pages/<id>/`. A new page is added by creating one directory — no
edits anywhere else (proved with a temporary `recordings` slice: manifest
regeneration + discovery + menu + route with zero edits outside the
directory).

## New layout

```
server/
├─ main.ts                     # CLI entry (was server/backend/server.ts)
├─ core/                       # entity-agnostic infrastructure
│  ├─ app.ts                   # composition: createServices → buildApp → discoverPages → mountRoutes → listen → start hooks
│  ├─ contracts.ts             # PageModule, MenuContribution, PageServices, ServerConfig, capabilities
│  ├─ registry.ts              # discoverPages / mountRoutes / getMenu / assertPageModule / capability map
│  ├─ services.ts              # db, auth, publish, config, frontend, capabilities
│  ├─ live_routes.ts           # /dashboards/ws shared live feed (consumed by 3 pages → core)
│  ├─ runtime.ts               # (was backend/contracts.ts) Socket/Publish/WsData/topics/event
│  ├─ socket.ts, db.ts, static_routes.ts
│  └─ auth/, migrations/
├─ shell/                      # control-server frontend, page-agnostic
│  ├─ nav.tsx                  # ServerNav rendered from generated/pages.ts MENUS
│  ├─ live.ts                  # (was frontend/ts/services/serverws.ts)
│  ├─ {login,register,profile}.tsx
│  └─ pages/{login,register,profile}.html
└─ pages/                      # the pluggable vertical slices
   ├─ devices/     index.ts, backend/{registry,routes}.ts, frontend/{menu,device_list}.tsx, pages/device_list.html
   ├─ dashboards/ index.ts, backend/{registry,routes}.ts, frontend/*, pages/dashboard_*.html
   ├─ overlays/   index.ts, backend/{registry,routes}.ts, frontend/* (+overlay.css), pages/overlay_*.html
   └─ assets/     index.ts, backend/{registry,routes}.ts, frontend/*, pages/assets_list.html
```

Within each slice the two halves are named `backend/` (Elysia routes +
registry) and `frontend/` (browser components). The `PageModule` contract
mirrors this: the `server`/`client` fields were renamed to `backend`/
`frontend` (see `core/contracts.ts`).

`shared/ui/` stays the UI atom layer, and `shared/registry.ts` continues to
discover backend modules from both sides.

## Cross-page wiring

- Pages publish state in `server.init(s)` via `s.capabilities.provide(id, …)`
  and pull dependencies via `s.capabilities.require<T>(id)`.
- `dependencies: [ids]` gives topological init order (devices → dashboards,
  assets → overlays).
- Capabilities in use: `devices`, `dashboards`, `overlays`, `assets`.
- The module `controlRoutes(…)` (composed in `core/app.ts`) pulls the
  `dashboards` and `overlays` capabilities.
- The `/dashboards/ws` live feed is core (`core/live_routes.ts`): it serves
  the devices, dashboards and overlays pages, so it is not page-owned.
  Path unchanged.

## Manifests

`scripts/gen_pages.ts` scans `server/pages/*/frontend/menu.ts` →
`generated/pages.ts` (browser menu manifest) and `server/pages/*/index.ts`
→ `generated/pages.server.ts` (compiled-binary module list). Wired into
`predev`/`pretest`/`prebuild:*`; dev bootstrapping and `createFrontend`
re-run it. Both are gitignored (root `generated/`, the same sanctioned
door as the module manifests).

`scripts/gen_modules.ts` emits separate browser manifests for device cards,
server widgets, and device setup steps. Only dashboard pages that compose
widgets load the server widget registry and GridStack stylesheet. The device
setup page uses the role definitions and each module's optional `setup.tsx`,
without importing card registrations.

`scripts/gen_control_server_assets.ts` uses the same browser build as source
mode. For compiled builds it emits `generated/frontend-assets.ts` and
content-addressed files under `generated/frontend-files/`. Identical asset
bytes are embedded once through Bun's file loader, while their public URLs
and content types stay unchanged. `bun run smoke --compiled` checks both
binaries after `bun run build:client` and `bun run build:server`.

## Optimization measurements

| Metric | Before | After |
| --- | ---: | ---: |
| Setup JavaScript | 388,124 B | 131,932 B |
| Setup CSS | 86,543 B | 57,641 B |
| Device home JavaScript | 377,309 B | 254,392 B |
| Login CSS | 60,945 B | 56,961 B |
| Compiled frontend manifest | 2,252,526 B | 44,846 B |
| Duplicate TypeScript/TSX lines | 1,800 (1.81%) | 1,004 (1.02%) |
| Duplicate blocks | 134 | 97 |

Page sizes sum the distinct uncompressed files referenced directly by each
built HTML entry. Native file embeds reduced each compiled binary by about
3.4 MB; they do not reduce browser downloads. Leaflet still loads on first
render of a live map, and Twitch badge lookup data is used on the server.
The duplication scan uses committed snapshots of `shared/`, `server/`, and
`client/` at the start of the pass (`d9afc340`) and after the refactors.
Run jscpd 4.3.0 with `--format typescript,tsx --no-gitignore --min-lines 5
--min-tokens 50 --max-lines 10000` in each snapshot.

Executable lookup uses `Bun.which` rather than a child `which` process:
`strace` counted 100 child execs before and zero after for 100 lookups.
Repeated successful `--help` probes of the same executable went from 100
execs to one in a 100-probe check; replaced executables are re-probed.
Remote status, relay discovery, and the OBS switcher skip overlapping
ticks. Relay channels share the serialized interface snapshot on resend.

The idle OBS dry run on a local Linux host (15 seconds after warm-up)
measured three execs in both revisions, or 12/minute. It caught an
intermediate regression to 66 execs over the same window, corrected by
replacing telemetry's `ls` calls with `readdir`. Application CPU time was
0.09 s before and 0.10 s after. This short run does not establish a CPU
improvement or measure production hardware.

In a synthetic 1,000-folder asset tree, each redraw now builds the folder
index once instead of twice per visible row. Median time for depth lookups
fell from 18.5 ms to 0.03 ms; this is not a browser render benchmark.

The final application checks passed: 917 tests, TypeScript, server and
both client builds, packaging, install validation, and local smoke checks
in source and compiled modes. ARM64 was built but not executed. All 53 new
TypeScript files pass Biome. Its whole-tree check still fails (2,446 errors
at the start, 2,435 after the pass); unrelated formatting and lint issues
were left alone.

## File mapping (old → new)

| Old | New |
| --- | --- |
| `server/backend/server.ts` | `server/main.ts` |
| `server/backend/control_server.ts` | `server/core/app.ts` |
| `server/backend/contracts.ts` | `server/core/runtime.ts` |
| `server/backend/socket.ts` | `server/core/socket.ts` |
| `server/backend/db.ts` | `server/core/db.ts` |
| `server/backend/static_routes.ts` | `server/core/static_routes.ts` |
| `server/backend/auth/` | `server/core/auth/` |
| `server/backend/migrations/` | `server/core/migrations/` |
| `server/backend/devices/device_registry.ts` | `server/pages/devices/backend/registry.ts` |
| `server/backend/devices/device_{list,connection,page,viewer}_routes.ts` | `server/pages/devices/backend/routes.ts` |
| `server/backend/dashboards/dashboard_store.ts` | `server/pages/dashboards/backend/registry.ts` |
| `server/backend/dashboards/dashboard_routes.ts` | `server/pages/dashboards/backend/routes.ts` (+ `core/live_routes.ts`) |
| `server/backend/overlays/overlay_store.ts` | `server/pages/overlays/backend/registry.ts` |
| `server/backend/overlays/overlay_routes.ts` | `server/pages/overlays/backend/routes.ts` |
| `server/backend/assets/{asset_store,asset_routes,README}.ts` | `server/pages/assets/backend/{registry,routes}.ts` (+README) |
| `server/frontend/ts/devices/device_list.tsx` | `server/pages/devices/frontend/device_list.tsx` |
| `server/frontend/ts/dashboards/*` | `server/pages/dashboards/frontend/*` |
| `server/frontend/ts/overlays/*` | `server/pages/overlays/frontend/*` |
| `server/frontend/ts/assets/*` | `server/pages/assets/frontend/*` |
| `server/frontend/ts/{login,register,profile}.tsx` | `server/shell/{login,register,profile}.tsx` |
| `server/frontend/ts/services/serverws.ts` | `server/shell/live.ts` |
| `server/frontend/pages/device_list.html` | `server/pages/devices/pages/device_list.html` |
| `server/frontend/pages/dashboard_*.html` | `server/pages/dashboards/pages/*.html` |
| `server/frontend/pages/overlay_*.html` | `server/pages/overlays/pages/*.html` |
| `server/frontend/pages/assets_list.html` | `server/pages/assets/pages/assets_list.html` |
| `server/frontend/pages/{login,register,profile}.html` | `server/shell/pages/*.html` |
| `server/frontend/css/overlay.css` | `server/pages/overlays/frontend/overlay.css` |
| `shared/ui/components/nav.tsx` (ServerNav) | `server/shell/nav.tsx` (deleted from shared/ui) |
| — (new) | `server/core/{contracts,registry,services}.ts`, `scripts/gen_pages.ts`, `test/pages_boundaries.test.ts` |

`server/backend/` and `server/frontend/` are deleted.

## Module relocation

The control server's widget/overlay modules now live inside the page slice that
consumes them — they are discovered by the same flat registry as before
(`shared/registry.ts`), just from a per-page directory. `server/modules/` is
deleted; the device modules (`client/modules/`) are untouched (a separate
process). `shared/paths.ts` `MODULE_ROOTS` gains the two page-module roots, and
`test/boundaries.test.ts` `LAYOUT.moduleRoots` mirrors it so the isolation
invariants still hold.

| Old | New | Consumed by |
| --- | --- | --- |
| `server/modules/chat/` | `server/pages/dashboards/modules/chat/` | dashboards widget + overlays chat elements + device chat route |
| `server/modules/deck/` | `server/pages/dashboards/modules/deck/` | dashboards (Buttons widget) |
| `server/modules/stats/` | `server/pages/dashboards/modules/stats/` | dashboards (Stats widget) |
| `server/modules/overlay_elements/` | `server/pages/overlays/modules/overlay_elements/` | overlays (built-in elements) |
| `server/modules/overlay_templates/` | `server/pages/overlays/modules/overlay_elements/elements/templates/` | overlays (template catalog) |

Mechanics:

- Every `../../..` (root-bound) import inside a moved module gains two levels
  (`../../../../..`) — modules moved from depth 3 to depth 5.
- Discovery is manifest-driven: `scripts/gen_modules.ts` globs
  `${root}/*/<file>` across `MODULE_ROOTS`. The nested `overlay_elements/elements`
  root lets templates and WebRTC keep their own entry points, translations and
  module pages without flattening their code into the built-in registry.
- Page-slice code never imports its colocated modules directly — they reach
  pages only through the global registry and the generated manifests, so
  `test/pages_boundaries.test.ts` and `test/boundraries...` stay green with no
  rule changes.
- A page that gains a module adds `server/pages/<id>/modules` to
  `MODULE_ROOTS` (one line) — the scan, i18n merge, and generators all pick
  it up.

## Subdirectory naming

Within a page slice the two halves are named after their runtime, not the old
top-level tree layout: `server/pages/<id>/server/` → `server/pages/<id>/backend/`
and `server/pages/<id>/client/` → `server/pages/<id>/frontend/` (devices,
dashboards, overlays, assets). The `PageModule` contract fields mirror it:
`server` → `backend`, `client` → `frontend` (`core/contracts.ts`, the
`registry.ts` validator, `core/app.ts`, the four slice `index.ts` files).
HTML `script`/`link` refs and the `style.css` page-CSS `@import`s follow the
new names. The top-level `client/` app tree and `server/core/` are untouched.

## CSS relocation

CSS now sits next to the code that uses it. `shared/css/` keeps only the shared
foundation (tokens, base, layout, `style.css`); the component CSS moved into the
UI kit and each page's CSS into the slice/shell/frontend that uses it.
`shared/css/style.css` is the single `<link>`ed entry every page loads — it
`@import`s the shared files, the UI component CSS, and the relocated page files
in the same cascade order as before (only the paths changed). Module CSS
(`styles.css`) was already collocated with its module above.

| Old | New |
| --- | --- |
| `shared/css/components/*.css` (11 files) | `shared/ui/components/*.css` |
| `shared/css/pages/dashboard.css` | `server/pages/dashboards/frontend/dashboard.css` |
| `shared/css/pages/overlay_editor.css` | `server/pages/overlays/frontend/overlay_editor.css` |
| `shared/css/pages/assets.css` | `server/pages/assets/frontend/assets.css` |
| `shared/css/pages/auth.css` | `server/shell/auth.css` |
| `shared/css/pages/profile.css` | `server/shell/profile.css` |
| `shared/css/pages/setup.css` | `client/frontend/setup.css` |

## Entry points

- `bun dev` / `Dockerfile` ENTRYPOINT / `run.sh` / `scripts/smoke.ts`:
  `bun server/main.ts` (flags unchanged).
- `build:server` compiles `server/main.ts`; the compiled binary loads the
  page list from `generated/pages.server.ts` (runtime directory scans are
  unavailable inside the Bun `/$bunfs` mount).

## Guards

- `test/pages_boundaries.test.ts`: every `server/pages/<id>/` is a valid
  PageModule (id === directory, via the runtime `assertPageModule`); no
  cross-page runtime imports; core/shared never value-import a page; the
  shell reaches only shell/core/shared/generated.
- `test/boundaries.test.ts` LAYOUT updated for the new roots.
- `test/pages.test.ts` SERVER_PAGES now lists only the shell pages; slice
  pages are discovered from `server/pages/*/pages/` by `shared/frontend.ts`.
- All URLs and WebSocket paths are byte-identical to the pre-refactor
  server.

## Overlay implementation splits

- `server/pages/overlays/modules/overlay_elements/elements/live_map/index.tsx`
  owns Leaflet runtime state and rendering; prop normalization, history
  rendering, and editor controls live in the adjacent `live_map_props.ts`,
  `live_map_history.ts`, and `live_map_form.tsx`.
- `server/pages/overlays/backend/registry.ts` composes overlay operations;
  persistence/backfill and recorded map-route queries are separated into
  `registry_store.ts` and `registry_map_history.ts`.
- `shared/event_frame.ts` provides the common serialized WebSocket event
  envelope used by the server runtime and dashboard chat/stats modules.

## Runtime helper splits

- `client/modules/ctrlink_relay/rate_sampler.ts` owns relay throughput sampling
  and lifecycle; the relay backend supplies the live relay map and reads rates
  for its status snapshot.
- `client/modules/ctrlink_relay/sysfs.ts` owns the carrier, netdev-existence,
  and link-speed probes; backend exports preserve the existing test seam.
- `client/modules/ctrlink_relay/interfaces.ts` owns uplink filtering and address
  resolution; the backend keeps the direct-link state and stable public API.
- `client/modules/modems/modes.ts` owns RAT aliases, mode parsing, capability
  normalization, and display labels; `modems.ts` retains modem operations.
- `client/modules/modems/autodial.ts` owns the idempotent reconnect timer and
  gates dialing to modems in a usable registration state.
- `client/backend/remote.ts` skips a status poll while the previous asynchronous
  status generation is still running.
- `client/modules/encoder/pipeline_rpc.ts` owns pipeline file and repository
  RPCs; the encoder backend retains stream and process lifecycle.
- `client/modules/obs/switcher_settings.ts` merges validated switcher fields
  without mutating the previous config.
- `client/modules/ctrlink_streamer/udpip.ts` exposes a data-only tunnel snapshot
  and a count check; the backend retains registration with the uplink capability.
- `server/pages/projects/frontend/project_join.tsx` owns invite preview and
  acceptance. `server/pages/assets/frontend/assets_tree.ts` owns tree depth
  and drop checks.

## Final completion audit

The follow-up audit consolidated the remaining local HTML attribute escaping
and encoder record checks into shared helpers. The WebRTC TURN refresh now
skips a tick while a previous credential mint is still running. Modem discovery
also reuses each `mmcli -m … --output-keyvalue` response to obtain the bearer
gateway, eliminating one redundant `mmcli` process per modem scan.

One-shot child processes that only need captured output use
`shared/process.ts`; its input option also covers password delivery to
`chpasswd`. The speed-test tar extraction and SSH password update now use that
layer. Remaining direct spawns are intentionally streaming or supervised
processes (`srtla_send`, encoder, broadcaster, speed-test, and `ip monitor`),
or belong to the separate Rust UDP relay. Install-host test interception and
client dry-run behavior remain in their context-specific wrappers so their
safety semantics are preserved. The shared capture helper does not impose a
generic timeout on commands with different lifecycle requirements.

The remaining five Leaflet PNGs were checked with a pixel-identical lossless
re-encode; each candidate was larger, so all were left unchanged. Earlier logo
and PWA icon optimizations remain in place. The English and Czech manuals and
overlay documentation now reference the current `server/main.ts` and page
slice paths. `AGENTS.md` already describes the current module boundaries.

The named large files were reviewed after their cohesive helper extractions.
The remaining large files are single module coordinators or single views; no
additional split was made where it would fragment shared lifecycle state or
one UI surface without an independent seam. Relay coordination remains the
largest stateful unit. `ip` route lookups remain per-destination; modem detail
polling is single-flight, and the duplicate detail query identified in this
audit is removed. No device/server frame cadence was changed.

The whole-repository Biome backlog remains intentionally outside this pass:
formatting every legacy file would create a broad unrelated rewrite. The
baseline and final counts above are retained as the measured scope; changed
files were type-checked and the affected tests were rerun.
