# Handoff Document — OAuth Authentication Module for Ctrl-IRL

**Target:** AI coding agent (Claude / GPT / equivalent)  
**Repository:** `https://github.com/majklovec/ctrlirl`  
**Task:** Add OAuth registration and authorization (Kick, Apple, Google, Twitch) to the server  
**Estimated effort:** 3–5 working sessions  
**Priority:** P1 (blocks user accounts and multi-device features)

---

## 1. Mission

Integrate a self-contained authentication module into the Ctrl-IRL server that supports:

- **OAuth 2.0 / OIDC** sign-in via **Kick**, **Apple**, **Google**, **Twitch**
- **Registration-on-first-login** (JIT user provisioning — no separate signup flow)
- **Session management** (HTTP-only cookie)
- **Authorization guard** for protected routes / capability calls
- **Logout**

The module MUST NOT break existing device-management functionality.

---

## 2. Context and Assumptions (⚠️ VERIFY BEFORE CODING)

The prior analysis suggested the following, but these were **inferred** from the repo's public structure. The agent **MUST verify** each before implementing:

| Assumption                                                     | How to verify                                                        | If false                                                   |
| -------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------- |
| Server runs on **Bun**                                         | `cat package.json` → look for `bun`, `bun-types`, `bun:sqlite` usage | Adapt tooling (`bun:sqlite` → `better-sqlite3` or similar) |
| Server uses a **modular architecture** with `server/modules/*` | `ls server/` and `ls server/modules/`                                | Match the actual pattern; do not invent a new one          |
| Modules communicate via a **capability bus**                   | Search for `capability`, `bus`, `registerCapability` in source       | Follow actual module-registration mechanism                |
| No existing auth layer                                         | `grep -ri "auth\|oauth\|login\|session" server/`                     | If partial auth exists, extend it — do NOT replace it      |
| Config loaded from env                                         | Inspect existing `config.ts` / `.env.example`                        | Follow existing config-loading pattern                     |
| HTTP framework is **Bun.serve** or similar                     | `grep -rn "Bun.serve\|fetch(" server/`                               | Adapt router registration style                            |

**If any assumption is false, STOP and record the discrepancy in a comment block at the top of the PR description. Adapt the plan rather than force-fitting.**

---

## 3. Scope

### In scope

- New `server/modules/auth/` module
- Four OAuth providers: Kick, Apple, Google, Twitch
- Session store (SQLite via `bun:sqlite` preferred, or in-memory fallback)
- User table (JIT provisioning on first login)
- Route handlers for `GET /auth/:provider`, `GET /auth/:provider/callback`, `POST /auth/logout`, `GET /auth/me`
- Cookie-based session middleware
- Authorization guard helper for protected routes/capabilities
- `.env.example` updates
- Unit tests for provider URL builders and code-exchangers (mocked)
- README section for the module

### Out of scope

- UI login page (a minimal `GET /auth/login` redirect hub is acceptable, but a full frontend is out of scope)
- Password / magic-link auth
- 2FA / MFA
- Account linking (attaching multiple providers to one user) — design data model to allow it later, but do not implement
- Admin roles / RBAC
- Rate limiting
- Email verification

---

## 4. Pre-flight Verification Checklist

Do these **in order** before writing any code. Report results in a comment at the top of the first commit.

```
[ ] Clone repo, run install, ensure project builds (`bun run build` or equivalent)
[ ] Identify HTTP server entry point and how routes are registered
[ ] Identify module-registration API (name, signature, file location)
[ ] Identify config system (how env vars are read, validated)
[ ] Identify persistence layer (bun:sqlite? ORM? in-memory?)
[ ] Identify test framework and how tests are run
[ ] Identify lint/format rules (eslint? prettier? biome?)
[ ] Confirm no existing auth module — if present, list its files
[ ] Locate .env.example and .gitignore (ensure secrets not committed)
[ ] Confirm typecheck command (`tsc --noEmit` or `bun typecheck`)
```

---

## 5. Architecture Requirements

### 5.1 Module isolation

The auth module MUST:

- Live entirely under `server/modules/auth/`
- Register itself through the same mechanism existing modules use (do NOT modify the bus/core unless strictly necessary — if you must, isolate the change)
- Export its capabilities through the bus (e.g. `auth.requireUser`, `auth.getUser`, `auth.logout`)
- Not import from other feature modules

### 5.2 Provider abstraction

All four providers MUST implement a single interface. Do not special-case in route handlers.

### 5.3 Data model (minimum)

```sql
CREATE TABLE IF NOT EXISTS auth_users (
  id            TEXT PRIMARY KEY,             -- internal user ID (UUID)
  email         TEXT UNIQUE,                  -- nullable (Apple may withhold)
  display_name  TEXT,
  avatar_url    TEXT,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS auth_identities (
  id                TEXT PRIMARY KEY,         -- UUID
  user_id           TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL,            -- 'kick' | 'apple' | 'google' | 'twitch'
  provider_user_id  TEXT NOT NULL,            -- subject from provider
  email             TEXT,
  raw_profile       TEXT,                     -- JSON blob of provider response
  created_at        INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id            TEXT PRIMARY KEY,             -- session token (hashed)
  user_id       TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at    INTEGER NOT NULL,
  user_agent    TEXT,
  ip            TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_auth_identities_user ON auth_identities(user_id);
```

The multi-identity design (separate `auth_identities` table) enables account-linking later without migration. **Do not skip this** — flattening into a single table will block Phase 2.

### 5.4 State/PKCE store

OAuth `state` and PKCE `code_verifier` MUST be persisted server-side (not in a cookie) with a **10-minute TTL** and **single use**. Use an in-memory `Map` with TTL sweep, or a short-lived table. Cookies are not acceptable for state because they can be replayed.

---

## 6. Directory Structure (target)

```
server/modules/auth/
├── index.ts                     # module entry: registers bus capabilities
├── backend.ts                   # route registration (or merged into index.ts — follow repo convention)
├── config.ts                    # env loading + validation
├── db.ts                        # schema init + prepared statements
├── session.ts                   # create / validate / revoke sessions
├── state-store.ts               # state + PKCE verifier store (TTL, single-use)
├── cookies.ts                   # cookie parse / serialize helpers (if not already in repo)
├── types.ts                     # AuthProvider, AuthUser, AuthTokens, Session
├── providers/
│   ├── index.ts                 # provider registry: { kick, apple, google, twitch }
│   ├── base.ts                  # shared helpers (HTTP fetch w/ timeout, JWT decode)
│   ├── kick.ts
│   ├── apple.ts
│   ├── google.ts
│   └── twitch.ts
├── routes/
│   ├── start.ts                 # GET /auth/:provider
│   ├── callback.ts              # GET /auth/:provider/callback
│   ├── logout.ts                # POST /auth/logout
│   └── me.ts                    # GET /auth/me
├── middleware.ts                # requireAuth guard
└── __tests__/
    ├── providers.test.ts
    ├── state-store.test.ts
    └── session.test.ts
```

If the repo has an existing convention that conflicts (e.g. `routes.ts` instead of `routes/`), **follow the repo convention**.

---

## 7. Interface Contracts

```ts
// server/modules/auth/types.ts

export type ProviderId = "kick" | "apple" | "google" | "twitch";

export interface AuthTokens {
    accessToken: string;
    refreshToken?: string;
    idToken?: string;
    expiresAt: number; // unix seconds
    scope?: string;
}

export interface AuthUser {
    providerId: ProviderId;
    providerUserId: string; // provider's stable subject id
    email?: string;
    emailVerified?: boolean;
    displayName?: string;
    avatarUrl?: string;
    raw?: unknown;
}

export interface PkcePair {
    verifier: string; // 43–128 char unreserved string
    challenge: string; // base64url(sha256(verifier))
    method: "S256";
}

export interface AuthProvider {
    id: ProviderId;

    /** Build authorization redirect URL. Include state and PKCE when supported. */
    getAuthorizationUrl(params: {
        state: string;
        pkce?: PkcePair;
        redirectUri: string;
    }): string;

    /** Exchange authorization code for tokens. */
    exchangeCode(params: {
        code: string;
        state: string;
        redirectUri: string;
        pkceVerifier?: string;
    }): Promise<AuthTokens>;

    /** Fetch or decode user profile from tokens. */
    getUserInfo(tokens: AuthTokens): Promise<AuthUser>;
}

export interface SessionRecord {
    id: string;
    userId: string;
    expiresAt: number;
}
```

**The route handlers MUST consume only this interface** — no `if (provider === 'apple')` branches in routes. Provider-specific logic lives in the provider file.

---

## 8. Per-Provider Implementation Details

### 8.1 Google

- **Endpoints:**
    - Auth: `https://accounts.google.com/o/oauth2/v2/auth`
    - Token: `https://oauth2.googleapis.com/token`
    - UserInfo: `https://openidconnect.googleapis.com/v1/userinfo`
- **Scopes:** `openid email profile`
- **PKCE:** Supported — use it.
- **userinfo:** Call the userinfo endpoint with Bearer token (do not rely on decoding `id_token` alone; verify `email_verified`).
- **Notes:** `prompt=select_account` recommended so users can switch accounts.

### 8.2 Twitch

- **Endpoints:**
    - Auth: `https://id.twitch.tv/oauth2/authorize`
    - Token: `https://id.twitch.tv/oauth2/token`
    - UserInfo: `https://api.twitch.tv/helix/users` (requires `Client-Id` header)
- **Scopes:** `user:read:email`
- **PKCE:** Supported — use `S256`.
- **Notes:** Twitch returns user array; take `data[0]`. `providerUserId` = `id`, `displayName` = `display_name`, `avatarUrl` = `profile_image_url`, `email` = `email`.

### 8.3 Kick

- **Endpoints:**
    - Auth: `https://id.kick.com/oauth/authorize`
    - Token: `https://id.kick.com/oauth/token`
    - UserInfo: `https://api.kick.com/public/v1/users`
- **Scopes:** `user:read` (add `user:read:email` if available — check docs)
- **PKCE:** **Required** — Kick mandates PKCE for all clients.
- **Notes:** Kick's docs explicitly call out localhost edge cases; use `http://localhost:3000/...` not `127.0.0.1`. Provider user id is `user_id` in the response.
- **Fallback:** If Kick's userinfo endpoint is unavailable or unstable, decode `id_token` (it is a JWT) and verify signature via their JWKS at `https://id.kick.com/.well-known/jwks.json`.

### 8.4 Apple

Apple is the most complex — build it last.

- **Endpoints:**
    - Auth: `https://appleid.apple.com/auth/authorize`
    - Token: `https://appleid.apple.com/auth/token`
    - JWKS: `https://appleid.apple.com/auth/keys`
- **Scopes:** `name email`
- **Client secret:** Must be a **JWT signed with ES256** using the `.p8` private key. Build it at request time; TTL max 6 months (use 15 minutes).
    - Headers: `{ alg: 'ES256', kid: <keyId> }`
    - Claims: `{ iss: <teamId>, iat, exp, aud: 'https://appleid.apple.com', sub: <clientId> }`
- **Redirect URI:** Must be **HTTPS** and must exactly match a return URL registered in the Apple Developer portal. **`http://localhost` will NOT work for Apple** — the developer must register a tunnel URL (ngrok / Cloudflare Tunnel) for local dev.
- **Response mode:** `form_post` is required for Apple when requesting `name`/`email`. This means the **callback handler must accept POST as well as GET** for Apple. Plan for it.
- **First-login gotcha:** `name` and `email` are only returned **once**, on first login. Persist them in `auth_identities.raw_profile` immediately. On subsequent logins, `email` and `name` are absent from the ID token — read from your DB.
- **ID token verification:** Fetch Apple's JWKS, verify signature, verify `iss === 'https://appleid.apple.com'`, `aud === clientId`, `exp > now`, `nonce` if used.
- **PKCE:** Supported, use it.

### 8.5 Provider registration sanity check

Each provider needs a client registered in their developer console. **These registrations are the human operator's responsibility, not the agent's** — the agent should document the exact steps in the module README (see §12).

---

## 9. Session Management

- **Token format:** 32 bytes random (`crypto.getRandomValues`) encoded base64url.
- **Storage:** Store the **SHA-256 hash** of the token in `auth_sessions.id` — never the raw token.
- **Cookie:** `Set-Cookie: ctrlirl_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 days) — add `Secure` when not on localhost.
- **Expiry:** Sessions expire after 30 days. Sliding window renewal is **out of scope** — implement fixed expiry.
- **Validation:** Look up by hash, check `expires_at > now`, return user or `null`.
- **Revocation:** `POST /auth/logout` deletes the session row and clears the cookie.
- **Cleanup:** On module init, delete expired sessions (`DELETE FROM auth_sessions WHERE expires_at < unixepoch()`). Optionally schedule via `setInterval` hourly.

### Cookie helpers

- If the repo already has cookie utilities (check `grep -rn "parseCookie\|serializeCookie" server/`), reuse them.
- Otherwise, add a minimal parser in `cookies.ts` — do **not** add a dependency for this.

---

## 10. Configuration

Add these to `.env.example` (leave values empty):

```env
# Common
AUTH_BASE_URL=http://localhost:3000
AUTH_SESSION_COOKIE_NAME=ctrlirl_session
AUTH_SESSION_TTL_SECONDS=2592000

# Google
AUTH_GOOGLE_CLIENT_ID=
AUTH_GOOGLE_CLIENT_SECRET=
AUTH_GOOGLE_REDIRECT_URI=${AUTH_BASE_URL}/auth/google/callback

# Twitch
AUTH_TWITCH_CLIENT_ID=
AUTH_TWITCH_CLIENT_SECRET=
AUTH_TWITCH_REDIRECT_URI=${AUTH_BASE_URL}/auth/twitch/callback

# Kick
AUTH_KICK_CLIENT_ID=
AUTH_KICK_CLIENT_SECRET=
AUTH_KICK_REDIRECT_URI=${AUTH_BASE_URL}/auth/kick/callback

# Apple (HTTPS required — use a tunnel locally)
AUTH_APPLE_CLIENT_ID=              # Service ID, e.g. com.example.ctrlirl.web
AUTH_APPLE_TEAM_ID=
AUTH_APPLE_KEY_ID=
AUTH_APPLE_PRIVATE_KEY_PATH=./secrets/AuthKey_XXXXXXXXXX.p8
AUTH_APPLE_REDIRECT_URI=https://your-tunnel.example/auth/apple/callback
```

`config.ts` MUST:

- Validate that if a provider is enabled (any of its vars set), **all** its required vars are set — throw on boot otherwise
- Permit disabling a provider entirely by leaving all its vars empty (module registers, but the provider route returns 404)
- Read Apple's `.p8` at boot, error clearly if missing
- Never log secret values

---

## 11. Route Contract

| Method | Path                       | Behavior                                                                                                                            |
| ------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/auth/login`              | Minimal HTML page listing enabled providers with links to `GET /auth/:provider`                                                     |
| `GET`  | `/auth/:provider`          | Create state + PKCE, store them, 302 to provider auth URL                                                                           |
| `GET`  | `/auth/:provider/callback` | Handle code, validate state, exchange, JIT-provision user, create session, set cookie, 302 to `AUTH_SUCCESS_REDIRECT` (default `/`) |
| `POST` | `/auth/apple/callback`     | Same as above, for Apple's `form_post` response mode                                                                                |
| `POST` | `/auth/logout`             | Delete session, clear cookie, 204                                                                                                   |
| `GET`  | `/auth/me`                 | Return `{ user: { id, email, displayName, avatarUrl } }` or 401                                                                     |

**Error responses:** OAuth callback errors MUST redirect to `AUTH_ERROR_REDIRECT` (default `/auth/login?error=<code>`) rather than returning raw JSON, so the user sees a friendly page. Log the full error server-side.

**State validation failures** (missing / expired / mismatched state): treat as a **403**, log the offending IP, do not proceed. This is a security-relevant event.

---

## 12. Security Requirements (non-negotiable)

```
[ ] All OAuth flows use PKCE (S256) where the provider supports it
[ ] State parameter: cryptographically random, ≥128 bits, single-use, TTL ≤10 min
[ ] Session tokens: ≥256 bits entropy, hashed at rest
[ ] Cookies: HttpOnly, SameSite=Lax, Secure outside localhost
[ ] Apple client secret: signed JWT, not pasted from a generator site
[ ] Apple ID token: signature verified against Apple JWKS; iss/aud/exp checked
[ ] Google ID token (if used): signature verified against Google JWKS; iss/aud/exp checked
[ ] Redirect URIs matched exactly (no wildcards)
[ ] No secrets in logs; redact tokens before printing
[ ] No tokens in URLs after callback (session cookie only)
[ ] `.p8` file and `.env` are in `.gitignore`
[ ] On state mismatch: reject, do not create session
```

---

## 13. Testing Plan

Tests run with the repo's existing test runner (likely `bun test`). Write **unit tests** that do not hit real providers:

### `providers.test.ts`

- For each provider: `getAuthorizationUrl` produces a URL containing the expected `client_id`, `redirect_uri`, `scope`, `state`, and `code_challenge` (for PKCE-enabled providers).
- For each provider: `exchangeCode` builds the correct POST body (mock `fetch`).
- For each provider: `getUserInfo` parses a canned fixture response into a normalized `AuthUser`.
- Apple: client secret is a well-formed JWT with `iss`, `aud`, `exp` claims; verify with `jsonwebtoken` or `jose` in the test.

### `state-store.test.ts`

- `put` returns a token; `consume` returns the same data once and `null` on second call.
- Expired entries are rejected.

### `session.test.ts`

- `createSession` writes a row whose `id` is the SHA-256 of the raw token.
- `validateSession(rawToken)` returns the user for a fresh session.
- `validateSession` returns `null` for an expired session.
- `revokeSession` deletes the row.

### Integration (manual, document in README)

- End-to-end flow per provider using a tunnel URL. **Not** automated — providers block CI callbacks.

---

## 14. Acceptance Criteria

The task is complete when **all** of the following are true:

```
[ ] `bun run build` (or repo's build command) passes
[ ] `bun run typecheck` passes with zero errors
[ ] `bun test` passes; new tests have ≥80% coverage of new code
[ ] Lint / format pass (matches repo config)
[ ] Server boots with all provider env vars empty (no crash; routes 404)
[ ] Server boots with all provider env vars set (happy path)
[ ] Server refuses to boot if one provider var is set but others are missing (clear error message)
[ ] Manual flow works end-to-end for at least Google and Twitch against a live account
[ ] Manual flow works for Kick (PKCE path) — verify against a real Kick app
[ ] Manual flow works for Apple (via tunnel + form_post) — verify against a real Apple Service ID
[ ] Cookie is set, session persists across requests, `/auth/me` returns the user
[ ] Logout clears the session and subsequent `/auth/me` returns 401
[ ] No secrets appear in `git status` or in log output
[ ] README documents each provider's console setup steps (client ID, secret, redirect URI, scope)
[ ] Existing device-management module still works (regression check)
```

---

## 15. Known Gotchas (read before coding)

1. **Apple requires HTTPS.** Local dev needs a tunnel. Document this prominently in the README — operators will hit this and be confused.
2. **Apple `form_post`.** The callback route for Apple must accept POST. If you only implement `GET`, Apple sign-in will silently fail.
3. **Apple returns `name` / `email` only once.** If your code doesn't persist them on first login, they're gone forever for that user. Test this explicitly.
4. **Kick PKCE is mandatory.** No fallback to plain OAuth.
5. **Kick localhost quirk.** Use `localhost`, not `127.0.0.1`, in redirect URIs.
6. **Twitch requires `Client-Id` header** on the userinfo call, in addition to `Authorization: Bearer`.
7. **Google userinfo returns `email_verified`.** Store it — future features (email change, account linking) will need it.
8. **Bun's `fetch` doesn't auto-follow redirects** the same as Node in all cases — pass `redirect: 'follow'` explicitly when needed, and add `AbortSignal.timeout(10_000)` to every outbound request.
9. **Cookie on localhost:** `Secure` flag will silently drop the cookie over `http://localhost`. Only set `Secure` when `NODE_ENV === 'production'` or `AUTH_BASE_URL` starts with `https://`.
10. **`state` collision:** use `crypto.randomUUID()` or 32 random bytes — do not use `Math.random()`.

---

## 16. Deliverables / PR Checklist

The PR MUST contain:

```
[ ] All source files listed in §6
[ ] Updated .env.example
[ ] Updated .gitignore (secrets/, *.p8, .env)
[ ] New tests under __tests__/
[ ] README section: server/modules/auth/README.md
    - Provider console setup (screenshots optional but links required)
    - Required env vars per provider
    - Local dev instructions (incl. Apple tunnel requirement)
    - Troubleshooting: common errors per provider
[ ] One commit per logical unit (provider-per-commit works well)
[ ] PR description includes the §4 pre-flight checklist results
[ ] PR description includes the §14 acceptance criteria with checkboxes
```

---

## 17. Reference Links

- Kick OAuth: https://docs.kick.com/getting-started/authentication
- Apple Sign in with Apple (REST): https://developer.apple.com/documentation/sign_in_with_apple
- Apple JWT client secret: https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret
- Google OAuth 2.0 for Web Server Apps: https://developers.google.com/identity/protocols/oauth2/web-server
- Google OpenID Connect: https://developers.google.com/identity/openid-connect/openid-connect
- Twitch Authentication: https://dev.twitch.tv/docs/authentication/
- Twitch Helix Users: https://dev.twitch.tv/docs/api/reference/#get-users
- OAuth 2.1 draft (PKCE defaults): https://datatracker.ietf.org/doc/draft-ietf-oauth-v2-1/

---

## 18. Escalation

If during §4 verification you find:

- **An existing auth module** — stop and open a discussion issue before proceeding; extending is different from building.
- **A different HTTP framework / router** — adapt the plan; do not introduce Bun.serve if the server uses something else.
- **No test framework** — add one (Bun's built-in test runner is the lowest-friction choice) in a separate preliminary commit.
- **A conflicting module-registration API** — the plan's `capability bus` assumption may be wrong; adapt.

Report blockers before writing more than ~200 lines of code. **Better to surface mismatches early than to deliver an out-of-shape PR.**

---

_End of handoff._
