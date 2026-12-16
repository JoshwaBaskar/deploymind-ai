# Architecture Documentation

## Central AI Orchestrator & 14-Agent Registry

DeployMind AI coordinates **14 specialized agents** through a central orchestrator (`server/agents/orchestrator.ts`) with persistent `plan_json` (8-step execution plan), `report_json` summary output, concurrent-run deduplication, tenant/RBAC enforcement, and live WebSocket telemetry (`/ws/agent/:taskId`).

| # | Agent | Phase | Core Responsibility & Boundary |
| :--- | :--- | :--- | :--- |
| 1 | **Repository Intelligence Agent** | Phase 1 | Scans file layout, detects languages, frameworks, package managers, build/test scripts, and missing configs (read-only). |
| 2 | **AI Code Review Agent** | Phase 1 | Identifies code duplication, empty catches, unguarded `JSON.parse`, loose equality, sync blocking I/O, and oversized modules citing exact file/line references. |
| 3 | **Bug Detection & Debugging Agent** | Phase 1 | Runs Python AST checks, `node --check`, stack-trace/log correlation, and assigns `confirmed` vs `potential` certainty. |
| 4 | **Autonomous Repair Agent** | Phase 1 | Generates minimal unified diffs and confidence explanations on isolated `deploymind/fix-*` branches. Never modifies `main` without human approval. |
| 5 | **AI Test Generation Agent** | Phase 2 | Detects coverage gaps, drafts unit/integration/regression tests (`generated` state), and executes only via allowlisted runners (`passed` / `failed`). |
| 6 | **Verification Agent** | Phase 1 | Runs allowlisted test/syntax commands (`shell: false`) on isolated repair branches, compares issue counts before/after, and rolls back regressions. |
| 7 | **DevSecOps Intelligence Agent** | Phase 2 | Scans for hardcoded secrets, `eval`/`shell=True`/XSS sinks, and redacts credentials before any LLM prompt or stored log. |
| 8 | **Dependency Intelligence Agent** | Phase 2 | Audits dependency manifests and lockfiles for unpinned versions, known advisories, and upgrade risk. |
| 9 | **Architecture Intelligence Agent** | Phase 3 | Builds module import graphs, extracts Express/FastAPI/Flask routes, flags coupling/SPOFs, and generates Mermaid diagrams. |
| 10 | **Deployment Intelligence Agent** | Phase 3 | Evaluates 14 modular provider adapters (`server/deployment/adapters.ts`), flags multi-provider ambiguity, and diagnoses deployment logs. |
| 11 | **Release Risk Intelligence Agent** | Phase 3 | Computes an explainable 0–100 evidence-weighted release risk score from open issues, test outcomes, dependency risk, and git working-tree state. |
| 12 | **Production Reliability Agent** | Phase 4 | Probes SSRF-validated public HTTP/HTTPS health URLs and correlates probe failures, project issues, and runtime logs into incident reports. |
| 13 | **Engineering Documentation Agent** | Phase 5 | Synthesizes repository-grounded Markdown artifacts (`overview`, `api`, `setup`, `architecture`, `release_notes`). |
| 14 | **Team Collaboration Agent** | Phase 5 | Enforces organization memberships, per-project RBAC (`read`/`write`/`approve`/`admin`), notifications, and audit logs. |
