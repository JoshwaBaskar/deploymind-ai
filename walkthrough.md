# Security Summary

**Reviewed Files**: 42
**Issues Resolved**: 10

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Cloud Metadata SSRF in AI Settings | `server/routes/api.ts` | 91 | `PUT /settings/llm` accepted any HTTP URL for `ollamaBaseUrl` without blocking link-local or cloud metadata hosts, allowing users to point outbound server health checks at internal metadata services. | High | Fixed | Added `validateOllamaUrl()` to allow only HTTP/HTTPS URLs and explicitly reject cloud metadata endpoints (`169.254.*`, `metadata.google.internal`, `metadata`). |
| Path Traversal in Test Generator | `server/agents/codeReviewAndTesting.ts` | 293 | `generateTestsForWorkspace` resolved `options.targetFile` directly inside the workspace without boundary confinement, allowing traversal strings to target files outside the project directory and causing unhandled server errors. | High | Fixed | Enforced `resolveSafePath(workspacePath, options.targetFile)` before reading the file, verified file existence, and mapped traversal/missing-file errors to HTTP `400` in `server/routes/platformRoutes.ts`. |
| Cross-Tenant Live Agent Event Leak over WebSockets | `server.ts` & `server/agents/orchestrator.ts` | 86 | Any authenticated user connecting to `/ws/agent` (or `/ws/agent/:taskId`) received live task events broadcast for all tenants without verifying project membership or upgrade origin. | High | Fixed | Bound each socket subscriber to `user.id`, enforced `hasProjectAccess()` on both `/ws/agent/:taskId` upgrades and every `broadcastTaskEvent()` emission, and validated upgrade `Origin` headers against the app host. |
| Missing Auth Type Checks & Brute-Force Limits | `server/routes/api.ts` | 150 | `POST /auth/register` and `POST /auth/login` did not verify string types or password bounds before calling string normalization and key derivation, causing unhandled exceptions (`500`) and leaving sign-in attempts unthrottled. | Medium | Fixed | Added strict string type and length validation (`400`) on email, name, and password, plus sliding-window per-client rate limiting (`429`) on login and registration routes. |
| Missing Strict ID Validation Across API Routes | `server/routes/api.ts`, `server/routes/platformRoutes.ts`, `server/security/auth.ts` | 65 | Route parameters (`:id`), `?projectId=` filters, and `assertProjectAccess()` coerced decimals or non-numeric strings inconsistently instead of validating positive integers (`400`) and missing records (`404`). | Medium | Fixed | Added `parsePositiveIntId()` across route modules and enforced `Number.isSafeInteger(projectId) && projectId > 0` in `assertProjectAccess()`. |
| API Response Caching & Stale Expired Session Rows | `server.ts` & `server/security/auth.ts` | 40 | `/api/*` endpoints lacked explicit `Cache-Control: no-store` headers, and expired session tokens remained in SQLite until presented again. | Medium | Fixed | Added `Cache-Control: no-store` middleware across `/api/*` and added startup + hourly `pruneExpiredSessions()` cleanup comparing ISO8601 timestamps accurately. |
| Ephemeral Encryption Visibility & Full GitHub Disconnect | `server/security/guardrails.ts` & `server/routes/api.ts` | 120 | Server startups and security audits did not surface whether `DEPLOYMIND_ENCRYPTION_KEY` was persistently configured, and `DELETE /github/disconnect` omitted OAuth grant revocation. | Medium | Fixed | Added `isPersistentEncryptionConfigured()` startup warnings and audit reporting, wrapped token decryption errors cleanly, and aligned `DELETE /github/disconnect` with OAuth grant revocation. |
| Unhandled Expired Sessions in Client State | `src/services/api.ts` & `src/context/AuthContext.tsx` | 24 | When a session expired (`401` response from the API), the frontend kept stale user state in memory and left protected views broken instead of signing out cleanly. | Medium | Fixed | Added an Axios response interceptor that clears the in-memory token and resets React auth state automatically on `401` responses from non-auth endpoints. |
| Workspace Branch Left Dirty on Failed Repair Verification | `server/agents/orchestrator.ts` | 506 | When automated sandbox verification failed during repair approval, file edits were reverted but git remained on the temporary `deploymind/fix-*` branch with modified tracked files. | Low | Fixed | Updated rollback to delete newly created files, restore originals, and run `git checkout -f <baseBranch>` so the workspace always returns to a clean base branch. |
| Auth Input Accessibility & Autofill Semantics | `src/pages/AuthPage.tsx` | 115 | Sign-in and registration form inputs lacked explicit `htmlFor`/`id` bindings and `autoComplete` attributes for password managers and assistive technology. | Low | Fixed | Added `htmlFor`, `id`, `autoComplete`, and `maxLength` attributes to the authentication form fields. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server/ai/llmProvider.ts` | Server-side AI provider keys are loaded from environment variables (`process.env.GEMINI_API_KEY`) and never exposed in browser code. |
| Password & Session Storage | `server/security/auth.ts` | Passwords use per-user random salts with `crypto.scryptSync` and constant-time comparison (`crypto.timingSafeEqual`); session tokens are SHA-256 hashed before database lookup. |
| Multi-Tenant Authorization | `server/security/auth.ts` | Every project, issue, repair, and platform route calls `assertProjectAccess()` or filters via `accessibleProjectsClause()`, returning `404` to outsiders and `403` on insufficient RBAC roles. |
| SQL Queries | `server/routes/api.ts` & `server/routes/platformRoutes.ts` | Database reads and writes use parameterized prepared statements via SQLite bindings. |
| Monitoring Endpoint SSRF | `server/security/guardrails.ts` | `validateSafeMonitorUrl()` resolves hostnames and blocks loopback, private LAN ranges, and cloud metadata IPs before outbound health probes run. |
| GitHub Webhook Verification | `server/github/githubClient.ts` | Incoming webhook payloads are verified against HMAC-SHA256 signatures using `crypto.timingSafeEqual`. |

## PoC Verification

### Cloud Metadata SSRF Blocked in LLM Settings

#### Summary
| Field | Value |
|---|---|
| Issue Type | Server-Side Request Forgery (SSRF) in Outbound Provider Configuration |
| Impact | High |
| Affected File | `server/routes/api.ts:91` |
| Test Scenario | `PUT /api/settings/llm` with `{"provider":"ollama","ollamaBaseUrl":"http://169.254.169.254/latest/meta-data/","ollamaModel":"qwen2.5-coder:7b","geminiModel":"gemini-2.5-flash"}` |

#### How It Was Fixed
Added `validateOllamaUrl()` in `server/routes/api.ts` to validate the protocol (`http:` / `https:`) and block cloud instance metadata IP ranges (`169.254.*`) and hostnames (`metadata.google.internal`, `metadata`) before saving configuration or running `checkLLMHealth()`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Test payload arrives at `PUT /api/settings/llm` (`server/routes/api.ts`) | Request enters authenticated handler |
| 2 | Reaches `validateOllamaUrl('http://169.254.169.254/latest/meta-data/')` | Hostname matches blocked link-local metadata range `169.254.*` |
| 3 | Handler responds immediately with HTTP `400` and does not persist or fetch URL | **Handled Safely** |

#### Conclusion
**Fix Verified** - Cloud metadata hosts are rejected before storage or outbound health checks occur.

---

### Path Traversal Blocked in Test Generation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Path Traversal in Workspace Source Lookup |
| Impact | High |
| Affected File | `server/agents/codeReviewAndTesting.ts:293` & `server/routes/platformRoutes.ts:302` |
| Test Scenario | `POST /api/projects/:id/tests/generate` with `{"targetFile":"../../etc/passwd"}` |

#### How It Was Fixed
Constrained `options.targetFile` through `resolveSafePath(workspacePath, options.targetFile)` inside `generateTestsForWorkspace` and mapped confinement and missing-file errors to HTTP `400`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with `targetFile: "../../etc/passwd"` reaches `POST /api/projects/:id/tests/generate` | Handler verifies write permission on project |
| 2 | `generateTestsForWorkspace()` invokes `resolveSafePath(workspacePath, "../../etc/passwd")` | Resolved path escapes `workspacePath` and throws `Path traversal blocked` |
| 3 | Route catch block classifies the confinement error and returns HTTP `400` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Arbitrary filesystem paths outside the project workspace are rejected before any file read takes place.

---

### Strict Auth Input Validation and Rate Limiting

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Input Type Validation & Brute-Force Protection |
| Impact | Medium |
| Affected File | `server/routes/api.ts:150` |
| Test Scenario | `POST /api/auth/login` with `{"email":12345,"password":["bad"]}` and repeated invalid login attempts |

#### How It Was Fixed
Added explicit type checks verifying `email`, `name`, and `password` are strings within allowed length bounds, plus a sliding-window IP/account rate limiter returning HTTP `429`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Non-string credentials arrive at `POST /api/auth/login` | Type guard detects `typeof email !== 'string'` |
| 2 | Request is rejected immediately with HTTP `400` prior to `verifyPassword` | No unhandled exception (`500`) |
| 3 | Repeated failed login requests hit `isAuthRateLimited()` | Handler returns HTTP `429` |

#### Conclusion
**Fix Verified** - Malformed payloads cannot trigger runtime crashes, and rapid brute-force attempts are throttled with `429`.

---

### Multi-Tenant WebSocket Stream Isolation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Tenant Live Event Exposure over WebSocket Subscriptions |
| Impact | High |
| Affected File | `server.ts:86` & `server/agents/orchestrator.ts:188` |
| Test Scenario | Tenant B connects to `/ws/agent` and `/ws/agent/<tenantATaskId>` while Tenant A runs repository analysis |

#### How It Was Fixed
Bound each WebSocket connection in `subscribeTaskSocket(taskId, user.id, ws)` to the authenticated user ID, enforced `hasProjectAccess()` on `/ws/agent/:taskId` upgrades (`403`) and inside `broadcastTaskEvent()` for every wildcard/task subscriber, and validated upgrade `Origin` headers against the server host.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Tenant B requests upgrade to `/ws/agent/<tenantATaskId>` | Upgrade handler checks `hasProjectAccess(taskRow.project_id, userB.id, 'read')` -> returns `403 Forbidden` |
| 2 | Tenant B connects to `/ws/agent` (`*`) and Tenant A triggers analysis on Project A | `broadcastTaskEvent()` queries `agent_tasks.project_id` and checks `hasProjectAccess(projectId, sub.userId, 'read')` per subscriber |
| 3 | `hasProjectAccess()` evaluates `false` for Tenant B and `true` for Tenant A | Tenant A receives live events; Tenant B receives zero frames (**Handled Safely**) |

#### Conclusion
**Fix Verified** - Live agent execution telemetry is strictly scoped to authorized project members.

