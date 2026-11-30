# Handoff: Add Sentry Error Monitoring to `ctrlirl`

---

## 1. Context & Objective

`ctrlirl` is a Bun-based project (a "controller" app — verify exact structure in step 2) with both a client and a server component. The goal is to add **Sentry** for:

-   Automatic error capture (uncaught exceptions, unhandled rejections)
-   Server-side error reporting for `Bun.serve`
-   Performance tracing (baseline)
-   Source-map-backed stack traces for production builds

Use the official **`@sentry/bun`** SDK. Do **not** use `@sentry/node` — it is not the recommended path for Bun.

**Definition of done:** a deliberately thrown error in both the client and server entry points appears in the Sentry dashboard with a readable stack trace, and no new build/lint/test failures are introduced.

---

## 3. Implementation Plan

### Step 3.1 — Install dependencies

From the repo root (or each workspace, if it is a monorepo — install in every package whose code runs independently):

```bash
bun add @sentry/bun
```

Commit the updated `bun.lock` (or `bun.lockb`). Do **not** commit `.env`.

---

### Step 3.2 — Create instrumentation files

Sentry must be initialized **before any other module is imported**. Create one instrumentation file per runtime entry point.

`instrument.ts` at the root.

Template (adjust `environment`/`release` to match what you found in step 2):

```ts
// instrument.ts
import * as Sentry from "@sentry/bun";

Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? "development",
    release: process.env.SENTRY_RELEASE, // e.g. git SHA or package version
    tracesSampleRate: process.env.NODE_ENV === "production" ? 0.2 : 1.0,
    // sendDefaultPii: false,  // keep default; enable only if policy allows
    // integrations: [ ... ] // add framework integrations if you identify one
});
```

Notes:

-   **No `import` of application code may precede this file in the entry chain.** The safest way to enforce this is preloading (step 3.4).
-   Do not hard-code the DSN. It must come from env.
-   If the repo runs in a non-Node-like environment that lacks `process.env` in some contexts, verify Bun still exposes it (it does for normal Bun scripts; flag if the project targets edge runtimes).

---

### Step 3.3 — Wire up the entry points

For each runtime entry point identified in step 2, do **one** of the following:

**Option A (preferred when there is a build step):** add the Sentry Bun plugin to `Bun.build`:

```ts
import { sentryBunPlugin } from "@sentry/bun/plugin";

await Bun.build({
    entrypoints: [
        /* existing */
    ],
    outdir: "./dist",
    target: "bun",
    plugins: [sentryBunPlugin()],
});
```

**Option B (no build step):** update the relevant `package.json` scripts to preload the instrumentation file:

```jsonc
{
    "scripts": {
        "start:client": "bun --preload ./client/instrument.ts ./client/index.ts",
        "start:server": "bun --preload ./server/instrument.ts ./server/index.ts",
    },
}
```

Use the actual entry files you found. Do not invent new scripts unless a script is missing.

**For `Bun.serve`:** if the SDK version supports it, also call `Sentry.setupBunServerErrorHandling()` immediately after `Sentry.init`. Check the installed SDK version first:

```bash
bun pm ls @sentry/bun
```

If the function is not exported by the installed version, skip it and rely on default uncaught-error capture — do not add a custom error handler wrapper.

---

### Step 3.4 — Environment variables

Add to `.env.example` (create it if missing) and document in `README.md`:

```ini
SENTRY_DSN=
SENTRY_RELEASE=
NODE_ENV=development
```

Update `.gitignore` to ensure `.env` is ignored (verify, do not blindly append).

**Do not** commit a real DSN. If you need a DSN to test locally, ask the human operator to provide it or point you to a sandbox project. If no DSN is available, `Sentry.init` with `dsn: undefined` is a no-op and the app must continue to start normally — verify this.

---

### Step 3.5 — Optional: source maps for release builds

Only do this if a build step produces minified/bundled output (step 2.3). If the project runs from source under Bun, **skip this step** and note it in the report.

If applicable:

1. Add `@sentry/cli` as a dev dependency.
2. Create a `.sentryclirc` **template** (do not commit secrets); document required `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` in README.
3. In CI, after building: create release → upload source maps → finalize release.
4. Ensure `Sentry.init` sets `release` to the same value CI used.

If CI configuration is non-trivial or secrets are unavailable, **defer** — open a follow-up issue instead of half-implementing.

---

## 4. Verification Checklist

Run all of these and paste the results into the handoff completion report.

-   [ ] `bun install` succeeds from clean state (`rm -rf node_modules && bun install`).
-   [ ] App starts normally **without** `SENTRY_DSN` set (no crash, no noisy warnings).
-   [ ] With a valid `SENTRY_DSN`, start the app and confirm via logs that Sentry initialized.
-   [ ] Throw a synthetic error in the server and confirm it appears in the Sentry dashboard (include event URL in report).
-   [ ] Throw a synthetic error in the client and confirm likewise.
-   [ ] An unhandled rejection (e.g. `Promise.reject(new Error("test"))` in a startup path) is captured.
-   [ ] If traces enabled: a request/operation appears under Performance in Sentry.
-   [ ] Stack trace in Sentry points to the correct source file/line.
-   [ ] Existing scripts still work: `bun run <each script>`.
-   [ ] Type check passes (if `tsconfig.json` present): `bunx tsc --noEmit` (or the project's configured command).
-   [ ] Lint passes (if a linter is configured).
-   [ ] Existing tests pass: `bun test` (or configured command).
-   [ ] CI pipeline (if any) passes on the branch.

Remove all synthetic test code (throws, `captureMessage`, test routes) before opening the PR — or, if it is acceptable and useful, put it behind a `NODE_ENV !== "production"` guard and note the decision in the PR description.

---

## 5. Files Expected to Change

Annotate the actual list once you have verified the repo layout:

| File                                      | Change                  | Status |
| ----------------------------------------- | ----------------------- | ------ |
| `package.json` / `bun.lock`               | Add `@sentry/bun`       | ⬜     |
| `client/instrument.ts` (or root)          | New file, `Sentry.init` | ⬜     |
| `server/instrument.ts` (or root)          | New file, `Sentry.init` | ⬜     |
| `build.ts` (if exists)                    | Add `sentryBunPlugin()` | ⬜     |
| `package.json` scripts (if no build step) | Add `--preload`         | ⬜     |
| `.env.example`                            | Add Sentry vars         | ⬜     |
| `.gitignore`                              | Ensure `.env` ignored   | ⬜     |
| `README.md`                               | Document setup          | ⬜     |
| `.sentryclirc` / CI (optional)            | Source map upload       | ⬜     |

---

## 6. Guardrails & Constraints

-   **No secrets in the repo.** DSN may be committed only if it is a public write-only DSN **and** the operator explicitly approves; default is env-only.
-   **No behavior changes** beyond instrumentation. Do not refactor error handling "while you're in there." If a pre-existing bug surfaces (e.g. swallowed exceptions that prevent capture), note it — do not fix it in this PR.
-   **No new dependency** other than `@sentry/bun` (and optionally `@sentry/cli` dev-only).
-   **Do not change `tracesSampleRate` above 0.2 in production.**
-   **Do not add `sendDefaultPii: true`** without operator sign-off.
-   **Preserve public API** of the client and server; the integration must be transparent to consumers.
-   Follow the repo's existing code style (check for `.editorconfig`, `prettier`, `eslint`, and mimic neighboring files).

---

## 7. Rollback Plan

The change is additive. To revert:

1. Revert the commit(s) on the branch.
2. `bun install` to restore lockfile.
3. Confirm app starts and existing tests pass.

No data migration or external state is created except Sentry project settings (which do not affect app runtime).

---

## 8. Open Questions for the Human Operator

Flag these to the operator **before** opening the PR:

1. Which Sentry organization/project should be used for `ctrlirl`? (Provide DSN.)
2. Should client and server report to **one** project or **two** separate ones? (Default: one project, differentiated via `environment` or a `service` tag — ask before assuming.)
3. Is PII capture (`sendDefaultPii`) permitted by policy? (Default: no.)
4. What production `tracesSampleRate` is acceptable? (Default proposed: 0.2.)
5. Is there a CI secret store for `SENTRY_AUTH_TOKEN` / `SENTRY_DSN`? If not, source-map upload is deferred.

---

## 9. Deliverables

The implementing agent must produce:

1. A branch (suggested: `feat/sentry-integration`) with the changes.
2. A PR description containing:
    - Repo structure findings from step 2 (fills in the assumptions).
    - The completed verification checklist with observed results.
    - Sentry event links proving capture in both client and server.
    - List of any deviations from this plan and the reason.
    - Answers to the open questions (or "blocked, awaiting operator").
3. A short note in `README.md` describing how a developer enables Sentry locally (set `SENTRY_DSN`, run `bun run <script>`, errors appear in project X).

If any step is blocked (missing DSN, unclear repo structure, no CI access), **stop and report** rather than guessing. Partial instrumentation with unverified capture is worse than none — it creates the illusion of monitoring.

---

## 10. Reference

-   Sentry Bun SDK: https://docs.sentry.io/platforms/javascript/guides/bun/
-   Bun tracing guide: https://docs.sentry.io/platforms/javascript/guides/bun/tracing/
-   `@sentry/bun` on npm: https://www.npmjs.com/package/@sentry/bun

---
