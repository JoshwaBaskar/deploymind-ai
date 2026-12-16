# Database Schema Documentation

DeployMind AI persists state in SQLite (`server/db/database.ts` for the Node.js runtime and `backend/app/models/models.py` for the standalone FastAPI schema).

## Core & Intelligence Platform Tables

| Table | Purpose | Key Foreign Keys |
| :--- | :--- | :--- |
| `users` | Registered engineer & admin accounts (`scrypt` hashed passwords) | — |
| `sessions` | SHA-256 hashed Bearer session tokens with expiry | `user_id → users.id` |
| `organizations` | Engineering organizations for multi-user collaboration | `owner_id → users.id` |
| `team_memberships` | Organization user memberships and roles (`viewer`..`owner`) | `organization_id → organizations.id`, `user_id → users.id` |
| `repository_permissions` | Fine-grained per-project RBAC grants (`read`, `write`, `approve`, `admin`) | `project_id → projects.id`, `user_id → users.id` |
| `projects` | Repository metadata, detected stacks, build/test commands, optional org assignment | `user_id → users.id`, `organization_id → organizations.id` |
| `github_connections` | AES-256-GCM encrypted user OAuth tokens, identity, scopes | `user_id → users.id` |
| `github_installations` | Per-user GitHub App installation IDs, account metadata, selection mode | `user_id → users.id` |
| `github_repositories` | Synchronized repositories scoped to user & installation | `user_id → users.id`, `installation_row_id → github_installations.id` |
| `webhook_deliveries` | Deduplicated GitHub webhook `X-GitHub-Delivery` event log | — |
| `repository_configurations` | Linked GitHub repo details, installation reference & workflow state | `project_id → projects.id` |
| `agent_tasks` | Top-level analysis & repair orchestration jobs (`plan_json`, `report_json`) | `project_id → projects.id` |
| `agent_executions` | Per-agent execution timeline records & durations | `task_id → agent_tasks.id` |
| `detected_issues` | Syntax, security, dependency, and config defects (`finding_certainty`) | `project_id → projects.id` |
| `code_reviews` | Maintainability, duplication, logic, performance, and standards findings | `project_id → projects.id` |
| `generated_tests` | AI-generated test suites separating `generated` vs sandboxed `passed`/`failed` runs | `project_id → projects.id`, `issue_id → detected_issues.id` |
| `dependency_analyses` | Package manifest, version pinning, advisory ID, and upgrade risk assessments | `project_id → projects.id` |
| `architecture_reports` | Module import graph, extracted API endpoints, coupling/SPOFs, Mermaid diagram | `project_id → projects.id` |
| `repair_suggestions` | Proposed branch fixes, confidence scores, PR links | `issue_id → detected_issues.id` |
| `repair_files` | Original vs proposed code and unified diff patches | `repair_id → repair_suggestions.id` |
| `verification_results` | Redacted test & build command execution logs | `repair_id → repair_suggestions.id` |
| `deployment_configurations` | Detected platform provider, readiness score, env names | `project_id → projects.id` |
| `deployment_checks` | Individual pass/warn/fail configuration checks | `deployment_config_id → deployment_configurations.id` |
| `release_assessments` | Explainable 0–100 release risk score, evidence factors, and recommendations | `project_id → projects.id` |
| `monitoring_endpoints` | Monitored public HTTP/HTTPS health URLs & intervals | `user_id → users.id` |
| `monitoring_results` | Recorded status codes, latency, and incident reports | `endpoint_id → monitoring_endpoints.id` |
| `incidents` | Correlated reliability incidents, severity, root cause, recovery steps | `project_id → projects.id`, `endpoint_id → monitoring_endpoints.id` |
| `documentation_artifacts` | Generated Markdown docs (`overview`, `api`, `setup`, `architecture`, `release_notes`) | `project_id → projects.id` |
| `notifications` | User alerts for analysis, RBAC grants, and health incidents | `user_id → users.id` |
| `audit_logs` | Immutable security and mutation audit trail | `user_id → users.id` |
| `llm_settings` | Per-user Ollama / Gemini provider preferences | `user_id → users.id` |
