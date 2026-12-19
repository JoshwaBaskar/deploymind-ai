# DeployMind AI — Complete Code Audit, Bug Fixing & Production Hardening Report

**Audit Date:** 2026-12-19
**Repository:** `deploymind-ai`
**Scope:** React/TypeScript frontend (`src/`), Node.js/Express backend (`server.ts`, `server/`), Python FastAPI & analyzers (`backend/`), SQLite schema, GitHub OAuth/App integration, repair lifecycle, static analyzers, and deployment configs.

---

## 1. Executive Summary

A full source audit and hardening pass identified and resolved **critical security vulnerabilities, reliability bugs, false verification behaviors, OAuth instabilities, HTTP 429 archive download failures, TypeScript diagnostic gaps, and frontend UI bugs** across 34 modified files.

All automated checks pass:
- TypeScript type checking (`tsc --noEmit`): **PASS (exit 0)**
- Vite production build (`bun run build`): **PASS (exit 0, zero warnings)**
- Python unit tests (`backend/tests`): **7/7 PASS**
- Node.js backend integration & security tests (`server/tests/deploymind.test.ts`): **11/11 PASS**

> **Important Security Limitation:** No genuine isolated container/microVM runtime (Docker/Firecracker/gVisor) is wired into the application server yet. Per safe-engineering policy, **execution of untrusted repository test scripts (`unittest`, `node --test`, `pytest`) on the main server is now disabled by default (and always disabled when `NODE_ENV=production`)**. Safe static analysis (`tsc` programmatic API, `py_compile`, `node --check`, Python AST scanner) remains fully enabled.

---

## 2. Prioritized Bugs Identified, Root Causes & Fixes

### Critical / High Severity

| # | Area | Bug / Vulnerability | Root Cause | Fix Implemented |
|---|---|---|---|---|
| 1 | **Security / Multi-Tenant** | Arbitrary `installation_id` hijacking in `GET /api/github/callback` | Callback passed query param `installation_id` directly to `getInstallationMetadata()` (signed with the GitHub App's private key) and linked it to the caller's `user_id` without checking user ownership. | Now fetches `listUserAppInstallations(userToken)` first and **rejects with HTTP 403** (and audit-logs) any `installation_id` not authorized for the connected GitHub user. |
| 2 | **Security / RCE** | Untrusted repository code executed directly on main application server | `server/execution/sandbox.ts`, `server/agents/codeReviewAndTesting.ts`, and `backend/app/execution/sandbox.py` executed `unittest`, `node --test`, and `pytest` directly on the host OS without container/VM isolation. | Disabled untrusted test script execution by default (always disabled in `NODE_ENV=production`). Explicit opt-in flag `DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION=true` works only outside production. Safe non-executing syntax checks (`py_compile`, `node --check`) remain enabled. |
| 3 | **Repair Integrity** | False verification success when no tests ran | `runIsolatedVerification()` returned `{ command: 'static-post-repair-check', exitCode: 0, passed: true }` when `results.length === 0`. | Added `executed: boolean` field. When no check executes or sandbox execution is disabled, returns `{ executed: false, passed: false }`. Orchestrator records repair status as `'unverified'` and issue `verification_status` as `'skipped'` — never `'verified'` or `'repaired'`. |
| 4 | **Repair Integrity** | Guidance-only repairs corrupted source files | `generateRepairProposalForIssue()` appended Python `# DeployMind Remediation Guidance` comments directly to ANY file (including `.ts`, `.js`, `.json`) when `diag.proposedCode === null`. | When no safe automated patch exists, writes guidance to a separate `DEPLOYMIND_REMEDIATION_<issueId>.md` file instead of modifying original source code. |
| 5 | **Repair Integrity** | `approveAndVerifyRepair()` ignored commit errors & had fragile rollback | Ignored `commitRes.error`, called `ensureGitRepoAndBranch()` twice, checked hardcoded `default_branch`, and failed rollback on untracked `__pycache__/` files. | Checks `commitRes.error` before verification, calls branch setup once, tracks actual `baseBranch`, uses `git add -- <paths>` (flag-injection safe), passes sanitized `gitEnv`, and checks `git status --porcelain --untracked-files=no`. |
| 6 | **GitHub Archive (HTTP 429)** | Unreliable archive downloads, OOM risk, and workspace destruction on failure | `downloadGitHubArchiveToWorkspace()` had no retry/backoff, no `Retry-After` handling, no timeout, buffered entire zip into RAM (`arrayBuffer()`), silently truncated at 1500 files, skipped zip magic/symlink checks, and `api.ts` deleted `projDir` **before** downloading. | Implemented `GitHubApiError`, `ArchiveLimitError`, `ghRequestWithRetry()` (bounded 3-attempt exponential backoff + `Retry-After` + `x-ratelimit-reset` + timeouts + `X-GitHub-Api-Version: 2022-11-28`), streaming download to temp file with `MAX_ARCHIVE_BYTES` / `MAX_WORKSPACE_BYTES` limits, ZIP magic-byte & symlink checks, staging extraction, atomic swap preserving existing workspace on failure, guaranteed temp cleanup, and proper HTTP `429`/`413`/`404`/`502` API responses. |
| 7 | **GitHub OAuth** | Popup failure & hardcoded origin mismatches | (a) `src/pages/GitHubConnectionsPage.tsx` hardcoded `event.origin !== 'https://deploymind-ai.vercel.app'` (breaking local OAuth). (b) Passed non-standard `noopener=no` to `window.open()` (can break `window.opener` or return `null`). (c) `server/routes/api.ts` hardcoded `secure: true, sameSite: 'none'` on OAuth state cookie (breaks plain HTTP `localhost:3000`). (d) `server/oauthHelpers.ts` stored OAuth states in memory (lost on restart/multi-instance) and defaulted callback URL to Vercel locally. | Accepted `window.location.origin` (plus validated callback origin) in popup listener, removed `noopener=no`, validated `res.data.url` starts with `https://github.com/`, persisted single-use OAuth states in SQLite `oauth_states` table, added dynamic `isSecureRequest(req)` with `sameSite: 'lax'`, resolved local vs prod callbacks cleanly, and added 150ms close delay after `postMessage`. |
| 8 | **Security / Python Backend** | Arbitrary filesystem enumeration & unauthenticated WebSocket in `backend/app/main.py` | `POST /api/projects/{id}/deployment/analyze` accepted raw `workspace_path` with no confinement; `/ws/agent/{task_id}` accepted all connections without token check. | Confined `workspace_path` via `resolve_safe_path(settings.workspace_dir, ...)`, restricted CORS methods/headers, and required non-empty token on WebSocket upgrades. |
| 9 | **Security / Auth & CSRF** | `createCsrfToken()` crashed if `DEPLOYMIND_ENCRYPTION_KEY` was unset; CSRF race on login/register | `auth.ts` threw when env key was absent (even though `guardrails.ts` had fallback key logic). Frontend called `setUser()` before fetching `/auth/csrf`. | Unified key derivation via `getEncryptionKey()`. `/auth/login` and `/auth/register` now return `csrfToken` alongside `token`. Frontend sets `csrfToken` before `setUser()`. |
| 10 | **Security / Redaction & Path Safety** | Incomplete secret redaction, zip-bomb header bypass, path prefix bug, error leaks | Missing `ghs_`, `ghu_`, `ghr_`, and Slack token redaction; `upload-zip` trusted `entry.header.size` only; `DELETE /projects/:id` used `startsWith(workspaceRoot)` without `path.sep`; 500 handlers returned raw `err.message`. | Added token patterns (`ghs_`, `ghu_`, `ghr_`, `xox*`, private key blocks in Python), verified `dataBuf.length <= MAX_ENTRY_BYTES` after decompression, enforced `workspaceRoot + path.sep` and null-byte rejection, and stopped leaking 5xx error messages. |

### Medium / Low Severity

| # | Area | Bug | Fix Implemented |
|---|---|---|---|
| 11 | **TypeScript Diagnostics** | Missing `tsconfig.json` support, noisy `TS2580` on `process`, duplicate findings, generic error guidance | Added safe `tsconfig.json` parsing, minimal virtual `NodeJS.ProcessEnv` shim when `@types/node` is absent (so `process.env.APP_NAME` accurately reports `TS2322` instead of `TS2580`), deduplication by `(filePath, lineNumber, code)`, cross-referencing `package.json` for `TS2307`, and targeted explanations/fixes for `TS2307`, `TS2322`, `TS18048`, `TS2532`, `TS2345`, `TS2769`, `TS2580`, `TS2304`, `TS2339`, `TS7006`. |
| 12 | **Static Analyzers** | `pythonScanner.py` crashed full pipeline on failure; Windows backslashes; loose `"test"` placeholder filter; comment false positives; unbounded file walk | Wrapped Python scanner failure as warning, switched to `.as_posix()`, capped walk/file sizes (2000 files / 1 MB), used word-boundary placeholder regex, ignored single-line comments in JS/TS rules, and deduplicated final findings. |
| 13 | **Orchestrator** | Wrong stage labels during analysis; TS errors marked `'potential'` | Fixed pipeline stage names (`Code Review Completed`, `Architecture & Dependencies Mapped`, `Release Risk Assessed`) and marked `type_error` / `ts-compiler-*` findings as `'confirmed'`. |
| 14 | **Deployment Log Analyzer** | `/PORT/i` matched `"report"`, `"support"`, `"export"`, etc. | Changed to `/\bPORT\b|port \d+ is already/i` and added minimal `env` to `git status --porcelain`. |
| 15 | **GitHub Client** | `createGitHubRepairPullRequest` left orphan branches & didn't encode paths; OAuth repo sync didn't paginate or prune revoked repos | Encoded path segments, checked `422` only for already-existing branch, rolled back newly created branch on commit/PR failure, paginated `/user/repos` (up to 500 repos), and pruned revoked OAuth repos on sync. |
| 16 | **Database** | Missing `PRAGMA busy_timeout`, missing indexes, silent `addColumnSafe` error swallowing | Added `busy_timeout = 5000`, `oauth_states` table, 10 missing indexes, and `PRAGMA table_info`-based safe migrations (zero destructive resets). |
| 17 | **LLM Provider** | `JSON.parse` failed on markdown-fenced LLM output; timer leak in `checkLLMHealth` | Added `parseJsonFromLLM()` stripping code fences and moved `clearTimeout` into `finally`. |
| 18 | **Frontend UX** | `LandingPage` flash on reload; stale branch selection in `RepositoryDetailPage`; WS reconnect thrash in `AgentControlPage`; Safari `Invalid Date` on SQLite timestamps; invalid Tailwind `hover:bg-white/10/50`; missing Vercel SPA fallback | Added `loading` state in `AuthContext`/`App`, reset `selectedBranch` on repo change, used ref + debounce for WS reloads, added `parseUtcTimestamp()`, fixed Tailwind opacity classes, and added SPA fallback rewrite to `vercel.json`. |
| 19 | **CORS / WS / Rate Limit** | Inconsistent origin lists between `server.ts` and `auth.ts`; unbounded `authRateBuckets` | Shared `getAllowedOrigins()` helper across CORS, CSRF, and WebSocket checks; pruned expired entries in `authRateBuckets`. |
| 20 | **Build & Config** | Vite 8 warning for `__dirname`; incomplete `.env.example` | Replaced `__dirname` with `import.meta.dirname` in `vite.config.ts` and documented all environment variables in `.env.example`. |

---

## 3. Files Modified (34)

**Config & Environment:**
- [.env.example](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/.env.example)
- [vercel.json](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/vercel.json)
- [vite.config.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/vite.config.ts)

**Node.js / TypeScript Backend:**
- [server.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server.ts)
- [server/db/database.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/db/database.ts)
- [server/security/guardrails.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/security/guardrails.ts)
- [server/security/auth.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/security/auth.ts)
- [server/oauthHelpers.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/oauthHelpers.ts)
- [server/github/githubClient.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/github/githubClient.ts)
- [server/routes/api.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/routes/api.ts)
- [server/routes/platformRoutes.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/routes/platformRoutes.ts)
- [server/execution/sandbox.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/execution/sandbox.ts)
- [server/analyzers/projectAnalyzer.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/analyzers/projectAnalyzer.ts)
- [server/analyzers/pythonScanner.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/analyzers/pythonScanner.py)
- [server/agents/orchestrator.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/agents/orchestrator.ts)
- [server/agents/codeReviewAndTesting.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/agents/codeReviewAndTesting.ts)
- [server/agents/architectureAndRisk.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/agents/architectureAndRisk.ts)
- [server/ai/llmProvider.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/ai/llmProvider.ts)
- [server/tests/deploymind.test.ts](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/server/tests/deploymind.test.ts)

**Python Backend:**
- [backend/app/main.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/app/main.py)
- [backend/app/security/guardrails.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/app/security/guardrails.py)
- [backend/app/github/client.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/app/github/client.py)
- [backend/app/execution/sandbox.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/app/execution/sandbox.py)
- [backend/app/analyzers/project_analyzer.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/app/analyzers/project_analyzer.py)
- [backend/tests/test_security_and_analyzers.py](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/backend/tests/test_security_and_analyzers.py)

**Frontend:**
- [src/App.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/App.tsx)
- [src/context/AuthContext.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/context/AuthContext.tsx)
- [src/pages/GitHubConnectionsPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/GitHubConnectionsPage.tsx)
- [src/pages/RepositoryDetailPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/RepositoryDetailPage.tsx)
- [src/pages/AgentControlPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/AgentControlPage.tsx)
- [src/pages/CodeRepairsPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/CodeRepairsPage.tsx)
- [src/pages/TestVerificationPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/TestVerificationPage.tsx)
- [src/pages/DependenciesPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/DependenciesPage.tsx)
- [src/pages/OverviewPage.tsx](file:///c:/Users/CSE%20LAB%201/Downloads/deploymind-ai/src/pages/OverviewPage.tsx)

---

## 4. Tests Executed & Actual Results

| Suite | Command | Result |
|---|---|---|
| TypeScript Type Check | `node node_modules/typescript/bin/tsc --noEmit` | **PASS** (exit 0) |
| Frontend Production Build | `bun run build` | **PASS** (exit 0, 2358 modules, 686 ms, 0 warnings) |
| Python Unit Tests | `python -m unittest discover -s backend/tests -p 'test_*.py' -v` | **PASS** (7/7 tests in 0.089 s) |
| Node.js Integration & Security Tests | `node --test server/tests/deploymind.test.ts` | **PASS** (11/11 tests in 6.75 s) |

### Key Scenarios Verified
1. Security guardrails: secret redaction (`ghp_`, `ghs_`, `AIza`, `Bearer`), path traversal blocking, SSRF blocking (loopback, metadata IPs, non-HTTP schemes).
2. Deployment adapters: multi-provider detection (Vercel, Docker, Render, Fly.io) and ambiguity warnings.
3. End-to-end API flow: register → ZIP upload → Python AST finding (`shell=True`) → repair diff → safe syntax verification (`py_compile`) → honest `'unverified'` status when container sandbox unavailable.
4. GitHub App RS256 JWT signing/verification, AES-256-GCM encryption, webhook HMAC verification, and DB-backed single-use OAuth state nonce binding.
5. Multi-tenant isolation, RBAC (`viewer` / `write` / `approve` / `admin`), webhook delivery idempotency, and GitHub disconnect cleanup.
6. 14-agent platform registry, code review, log debugger, test generation, architecture Mermaid extraction, deployment log analyzer (no false positive on `"report"`/`"support"`), release risk, incident investigation, docs, and RBAC.
7. Audit regression suite: input validation, JSON 404, expired session pruning, SSRF on Ollama URL, rate limiting (429), failed repair rollback integrity, and cascading delete.
8. Hardening: `Cache-Control: no-store`, float ID rejection, encryption status reporting, WebSocket tenant isolation.
9. TypeScript compiler diagnostics: accurately detects `TS2307` (missing `dotenv` dependency), `TS2322` (`PORT` type mismatch), and `TS2322` (`process.env.APP_NAME` possibly undefined) with zero duplicate findings and zero noisy `TS2580`.
10. GitHub archive download (mocked `fetch`): authenticated `Bearer` + `X-GitHub-Api-Version` headers, HTTP 429 retry/backoff, fail-fast on long `Retry-After` (3600 s), HTTP 413 oversized archive rejection, and existing workspace preservation on failure.
11. OAuth callback configuration (`localhost:3000` in dev vs `deploymind-ai.vercel.app` in prod), cookie-based CSRF enforcement (403 without/wrong token, 200 with valid Origin + CSRF), multi-tenant callback `installation_id` hijack rejection (403), and guidance-only repair safety (never corrupts `.ts` files).

---

## 5. Remaining Limitations & Recommendations

1. **Container/MicroVM Sandbox for Test Execution:** Untrusted repository test execution (`unittest`, `pytest`, `node --test`) is safely disabled on the host server. To re-enable runtime test verification in production, integrate an isolated ephemeral container runner (e.g., Docker/gVisor with `--network=none`, `--memory=256m`, `--cpus=0.5`, read-only rootfs, and non-root UID) or delegate verification to GitHub Actions CI.
2. **WebSocket Proxy on Vercel:** Vercel rewrites (`/api/:path*`) do not proxy WebSockets (`wss://.../ws/agent`). For live streaming telemetry in production, connect directly to the Render backend WS origin (e.g. via a `VITE_WS_BASE_URL` env var) and authenticate using a short-lived ticket/cookie rather than query-string tokens.
3. **Large Monorepo / Fork Downloads (e.g. `JoshwaBaskar/linux`):** Downloading full zipballs of massive repositories like the Linux kernel fork will intentionally hit the `MAX_ARCHIVE_BYTES` limit (50 MB default) and/or GitHub secondary rate limits. For huge repositories, consider switching to GitHub Git Trees / Contents API shallow sparse inspection instead of full zipballs.
4. **Live External Integration Not Executed:** Tests used mocked GitHub API responses and synthetic fixtures mirroring `JoshwaBaskar/deploymind-broken-test` rather than mutating live GitHub accounts or hitting live rate limits. Manual smoke testing against your live GitHub App credentials is recommended after deployment.
5. **Untracked / Legacy Repo Artifacts:** `original-auth.txt` is tracked in git (consider removing if no longer needed). `walkthrough.md` and `node-test-results.txt` exist locally in the workspace.
6. **Frontend Bundle Size:** Vite reports the main JS chunk is ~1.08 MB minified (~295 KB gzipped). Consider route-level `React.lazy()` code splitting in a future optimization pass.
7. **Admin Bootstrap Passcode:** `DEPLOYMIND_ADMIN_PASSCODE` is reported by `/api/auth/bootstrap-status` but not yet enforced during first-user registration in `POST /api/auth/register`.
8. **Dependency Advisory Database:** `server/agents/securityAndDependencies.ts` uses a static bundled advisory list; integrate OSV.dev API lookups for live CVE coverage.

---

## 6. Required Environment Variable Changes

Review `.env.example` for the complete list. Ensure separate configs for local and production:

- **Local (`.env` — never commit):**
  - `NODE_ENV=development` (or unset)
  - `PORT=3000`
  - `APP_URL=http://localhost:3000`
  - `FRONTEND_URL=http://localhost:3000`
  - `GITHUB_CALLBACK_URL=http://localhost:3000/api/github/callback`
  - Local GitHub App/OAuth credentials (do NOT overwrite production secrets)
- **Production (Render Dashboard Environment Variables):**
  - `NODE_ENV=production`
  - `FRONTEND_URL=https://deploymind-ai.vercel.app`
  - `GITHUB_CALLBACK_URL=https://deploymind-ai.vercel.app/api/github/callback`
  - `DEPLOYMIND_ALLOWED_ORIGINS=https://deploymind-ai.vercel.app`
  - `DEPLOYMIND_ENCRYPTION_KEY=<strong 32+ char random secret>`
  - `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`
  - `MAX_ARCHIVE_BYTES=52428800` (optional)
  - `MAX_WORKSPACE_BYTES=104857600` (optional)
  - `MAX_EXTRACTED_FILES=2000` (optional)
  - `DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION=false` (keep `false` in production!)

---

## 7. Exact Local Commands to Run

```powershell
# Type check
node node_modules/typescript/bin/tsc --noEmit

# Build frontend production bundle
bun run build

# Run Python unit tests
python -m unittest discover -s backend/tests -p "test_*.py" -v

# Run Node.js backend integration & security tests
node --test server/tests/deploymind.test.ts

# Start local development server (serves API + Vite frontend on http://localhost:3000)
bun run dev
```

---

## 8. Exact Git Commands to Commit and Push

```powershell
# Review staged/modified files first (verify .env and data/ are NOT included)
git status
git diff --stat

# Stage audited changes
git add .env.example vercel.json vite.config.ts server.ts server/ backend/ src/ DEPLOYMIND_AI_AUDIT_REPORT.md

# Commit
git commit -m "Harden OAuth, GitHub archive downloads, TS diagnostics, repairs, and multi-tenant security"

# Push to main (review before pushing to trigger deployments)
git push origin main
```

---

## 9. Safe Deployment Instructions

### Render (Backend)
1. Confirm `DEPLOYMIND_ENCRYPTION_KEY`, `FRONTEND_URL=https://deploymind-ai.vercel.app`, `GITHUB_CALLBACK_URL=https://deploymind-ai.vercel.app/api/github/callback`, and all `GITHUB_*` secrets are configured in Render's Environment settings.
2. Ensure `DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION` is unset or `false`.
3. Note: SQLite database migrations (`oauth_states` table + new indexes) are **backward-compatible and non-destructive** — existing user data is preserved automatically on startup.
4. Trigger deploy (or auto-deploy on push to `main`).
5. Verify `GET https://deploymind-ai.onrender.com/api/health` returns `{ "status": "ok" }` with `Cache-Control: no-store`.

### Vercel (Frontend)
1. Verify `vercel.json` contains `/api/:path*` rewrite BEFORE the SPA fallback `/(.*) -> /index.html`.
2. Deploy frontend to `https://deploymind-ai.vercel.app` (no backend secrets should be set in Vercel).
3. Smoke-test:
   - Refresh directly on `/github` and `/repositories` (no 404).
   - Sign in, verify session persists across refresh without flashing LandingPage.
   - Click **Connect GitHub**, complete OAuth authorization, verify popup posts back and syncs repositories.
   - Analyze a small TypeScript repository and confirm `TS2307` / `TS2322` diagnostics appear without duplicates.
