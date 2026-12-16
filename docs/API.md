# API Reference

All protected routes require `Authorization: Bearer <token>` returned by `POST /api/auth/register` or `POST /api/auth/login`.
Repository-scoped endpoints enforce role-based access (`read`, `write`, `approve`, `admin`), returning `404` to unauthorized outsiders and `403` when an authenticated collaborator lacks the required permission tier.

## Authentication & Overview
- `GET /api/auth/bootstrap-status` — Check whether workspace accounts exist
- `POST /api/auth/register` — Create user account and session token
- `POST /api/auth/login` — Authenticate credentials
- `POST /api/auth/logout` — Revoke current Bearer session
- `GET /api/auth/me` — Return authenticated user profile
- `GET /api/overview` — Unified Engineering Intelligence command-center metrics, charts, tasks, PRs & release risk
- `GET /api/agents/registry` — Return the formal 14-agent registry and execution statistics

## Projects, Code Review & Bug Intelligence
- `GET /api/projects` — List accessible projects with issue, review, & deployment counts
- `POST /api/projects` — Create workspace from inline files (`write` pipeline)
- `POST /api/projects/upload-zip` — Multipart ZIP extraction (zip-slip confined) & analysis
- `GET /api/projects/:id` — Detailed project intelligence, issues, repairs, deployment, tasks (with `plan_json` & `report_json`)
- `DELETE /api/projects/:id` — Remove project and workspace files (`admin` required)
- `POST /api/projects/:id/analyze` — Trigger 8-step multi-agent analysis pipeline (`write` required)
- `GET /api/projects/:id/issues` — List detected issues (`confirmed` / `potential` certainty)
- `GET /api/code-reviews` / `POST /api/projects/:id/code-review` / `PATCH /api/code-reviews/:id` — List, run, and update AI Code Review findings
- `POST /api/projects/:id/debug-logs` — Correlate pasted stack traces or runtime logs against real workspace files

## Repairs, Pull Requests & AI Test Verification
- `POST /api/issues/:id/repair` — Stage minimal AI/AST repair diff proposal (`write` required)
- `GET /api/repairs/:id` — Fetch repair diff files & verification logs (`read` required)
- `POST /api/repairs/:id/approve` — Commit to isolated repair branch & run Verification Agent (`approve` required)
- `POST /api/repairs/:id/reject` — Reject repair proposal (`approve` required)
- `POST /api/repairs/:id/create-pr` — Open GitHub Pull Request for verified repair (`approve` required)
- `GET /api/tests` — List generated and executed tests
- `POST /api/projects/:id/tests/generate` — Generate unit/integration/regression tests in `generated` state (`write` required)
- `POST /api/tests/:id/run` — Execute a generated test via allowlisted sandbox runner and record `passed` / `failed` (`write` required)

## Dependencies, Architecture, Deployment & Release Risk
- `GET /api/dependencies` / `POST /api/projects/:id/dependencies/analyze` — Audit package manifests, lockfiles, advisories, and upgrade risk
- `GET /api/architecture` / `GET /api/projects/:id/architecture` / `POST /api/projects/:id/architecture/analyze` — Build module import graphs, extract API routes, flag coupling/SPOFs, and render Mermaid topology
- `POST /api/projects/:id/deployment/analyze` — Run 14-adapter deployment readiness analysis
- `POST /api/projects/:id/deployment/analyze-logs` — Diagnose build/deployment error logs
- `GET /api/release-risk` / `POST /api/projects/:id/release-risk/assess` — Compute explainable 0–100 evidence-weighted release risk score

## Production Reliability, Documentation & Team RBAC
- `POST /api/monitoring` / `GET /api/monitoring` / `POST /api/monitoring/:id/probe` — SSRF-safe HTTP/HTTPS health monitoring
- `GET /api/incidents` / `POST /api/incidents/investigate` / `PATCH /api/incidents/:id` — Incident investigation correlating probes, issues, and logs
- `GET /api/docs` / `POST /api/projects/:id/docs/generate` — Generate & retrieve Markdown engineering documentation (`overview`, `api`, `setup`, `architecture`, `release_notes`)
- `GET /api/team/overview` — List organizations, team memberships, repository RBAC grants, and audit activity
- `POST /api/team/organizations` / `POST /api/team/organizations/:id/members` / `DELETE /api/team/organizations/:id/members/:memberUserId`
- `POST /api/team/projects/:projectId/organization` / `GET|POST|DELETE /api/team/projects/:projectId/permissions`

## Multi-User GitHub App & Real-Time Streams
- `GET /api/github/connect?mode=oauth|install` — Start GitHub OAuth / App installation flow
- `GET /api/github/callback` — Validate browser-bound state nonce, link installations, sync repos
- `GET /api/github/connections` / `GET /api/github/repositories?sync=true`
- `GET /api/github/repositories/:id/branches` / `POST /api/github/repositories/:id/analyze`
- `POST|DELETE /api/github/disconnect`
- `POST /api/github/webhook` — HMAC-SHA256 verified, delivery-deduplicated webhook receiver
- `GET /api/admin/stats` — Role-restricted (`admin`) tenant summary
- `WebSocket /ws/agent/:taskId?token=...` — Live orchestration & execution progress events
