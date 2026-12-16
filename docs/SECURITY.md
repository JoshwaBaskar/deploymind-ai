# Database & Security Documentation

## Relational Schema (`server/db/database.ts` & `backend/app/models/models.py`)
Tables: `users`, `sessions`, `projects`, `github_connections`, `github_installations`, `github_repositories`, `webhook_deliveries`, `repository_configurations`, `agent_tasks`, `agent_executions`, `detected_issues`, `repair_suggestions`, `repair_files`, `verification_results`, `deployment_configurations`, `deployment_checks`, `monitoring_endpoints`, `monitoring_results`, `notifications`, `audit_logs`, `llm_settings`.

## Security Guardrails (`server/security/guardrails.ts` & `backend/app/security/guardrails.py`)
1. **Authentication & RBAC**: Salted `scrypt` password hashes with timing-safe verification; SHA-256 hashed Bearer session tokens held in React memory (not `localStorage`); server-enforced `requireRole` RBAC and strict `user_id` ownership filtering across all tenant queries.
2. **GitHub App & OAuth Isolation**: Single-use OAuth `state` bound to a SHA-256-hashed `HttpOnly; Secure; SameSite=None` browser cookie; user OAuth tokens AES-256-GCM encrypted at rest; short-lived GitHub App installation tokens minted server-side on demand via RS256 JWTs and never persisted or exposed to browsers/LLMs.
3. **Webhook Verification**: GitHub webhooks require valid `X-Hub-Signature-256` HMAC-SHA256 verification against raw request bytes and enforce duplicate delivery idempotency via `X-GitHub-Delivery`.
4. **Secret Redaction**: Tokens, API keys, and private key blocks are scrubbed from logs and code snippets before storage or LLM inference.
5. **Prompt Injection Defense**: Untrusted repository files and logs are wrapped in `<untrusted_data>` delimiters.
6. **Path Confinement**: ZIP extraction and file reads enforce `path.resolve` prefix checks to block Zip-Slip and path traversal.
7. **Command Execution**: Verification runs `execFile` (`shell: false`) with strict binary allowlists and stripped environment variables.
8. **SSRF Protection**: Monitoring URLs validate DNS records and reject loopback, link-local metadata (`169.254.169.254`), and private RFC1918 IP ranges.
