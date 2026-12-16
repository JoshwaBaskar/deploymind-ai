# DeployMind AI — All-in-One Autonomous Engineering Intelligence Platform

> **Detect. Diagnose. Repair. Deploy. Trust.**

DeployMind AI is a full-stack, multi-tenant **Autonomous Engineering Intelligence Platform** covering the entire software development lifecycle across **14 specialized, boundary-enforced agents**: repository intelligence, AI code review, AST/stack-trace debugging, controlled branch-based repair, AI test generation & sandboxed verification, DevSecOps scanning, dependency risk intelligence, architecture mapping, 14-provider deployment intelligence, explainable release risk gating, production reliability & incident investigation, documentation synthesis, and organization/repository RBAC.

---

## Key Platform Capabilities

1. **Central AI Orchestrator (`server/agents/orchestrator.ts`)**:
   - Exposes a formal 14-agent registry (`GET /api/agents/registry`) specifying each agent's responsibility, inputs, outputs, permissions, and execution boundary.
   - Executes an explicit 8-step analysis plan (`plan_json`) with structured reporting (`report_json`), concurrent-run deduplication, live WebSocket streaming, and failure isolation.
2. **Code Quality, Bug & Repair Intelligence**:
   - **Repository Intelligence & AI Code Review**: Language/framework detection, duplicated code blocks, empty catch blocks, unguarded `JSON.parse`, loose equality, sync blocking I/O in routes, and oversized module flagging.
   - **Bug & Stack-Trace Debugger**: Python AST scanner (`server/analyzers/pythonScanner.py`), Node syntax checks (`node --check`), stack-trace/log correlation against workspace files, and explicit `confirmed` vs `potential` finding certainty.
   - **Autonomous Repair & Verification**: Minimal unified diffs staged on isolated `deploymind/fix-*` branches with confidence explanations, explicit human approval, allowlisted verification (`python3 -m unittest`, `node --test`), automatic regression rollback, and GitHub PR creation.
   - **AI Test Generation**: Identifies coverage gaps and generates unit/integration/regression tests while strictly separating `generated` state from actual sandbox execution (`passed` / `failed`).
3. **DevSecOps, Dependencies & Architecture**:
   - **Security & Dependency Intelligence**: Secret redaction, injection/XSS/shell=True detection, lockfile auditing, unpinned versions, and known vulnerability advisories.
   - **Architecture Explorer**: Local import graph analysis, fan-in/fan-out coupling detection, circular dependency checks, single points of failure (SPOF), FastAPI/Flask/Express API endpoint extraction, interactive SVG topology, and Mermaid diagram export.
4. **Deployment, Release Risk & Production Reliability**:
   - **14-Provider Deployment Intelligence**: Modular `DeploymentAdapter` suite (Vercel, Render, Netlify, Cloudflare, Railway, Fly.io, AWS, Azure, GCP, Docker, Docker Compose, Kubernetes, Terraform, Serverless) + deployment/build log analyzer.
   - **Explainable Release Risk Gate**: Deterministic 0–100 risk score derived strictly from recorded open defects, unverified repairs, critical security/dependency issues, failing/unrun tests, and uncommitted workspace changes.
   - **Production Reliability & Incident Investigation**: SSRF-protected HTTP/HTTPS probes correlated with open code defects and pasted runtime logs to produce actionable recovery playbooks.
5. **Documentation Center & Team Collaboration (RBAC)**:
   - **Engineering Documentation Agent**: Generates and exports Markdown `overview`, `api`, `setup`, `architecture`, and `release_notes` grounded in repository evidence.
   - **Organizations & Repository RBAC**: Organizations, team memberships (`viewer`, `engineer`, `maintainer`, `admin`, `owner`), per-repository permission overrides (`read`, `write`, `approve`, `admin`), and tenant-scoped audit trails.

---

## Technology Stack

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide React, Recharts, React Router, Axios
- **Runtime Server**: Node.js Express + WebSockets (`ws`) + SQLite (`node:sqlite`) + Python 3.11 AST Scanner (port 3000)
- **Standalone Python Backend (`/backend`)**: FastAPI, Pydantic, SQLAlchemy 2.0, Uvicorn, Unittest
- **AI Engine**: Local Ollama REST API or server-side Gemini (`@google/genai ^3.9.0`, default `gemini-4-hydrogen`) with deterministic static fallbacks

---

## Quick Start (Local Development)

```bash
cp .env.example .env
npm install
npm run dev      # Starts Express + Vite full-stack server on http://localhost:3000
npm test         # Runs Node.js integration tests + Python backend unittest suite
```

---

## Documentation Index

- [Architecture Overview & 14-Agent Registry](docs/ARCHITECTURE.md)
- [REST & WebSocket API Reference](docs/API.md)
- [Database Schema](docs/DATABASE.md)
- [Security & Sandboxing Model](docs/SECURITY.md)
- [Docker Compose Setup](docker-compose.yml)

---

## Known Limitations & External Credentials

- **GitHub App Integration**: Multi-user GitHub authorization, installation repository syncing, branch/commit inspection, and Pull Request creation require `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_WEBHOOK_SECRET`. ZIP uploads and inline workspaces work immediately without GitHub credentials.
- **AI Reasoning Providers**: Live LLM reasoning requires either `GEMINI_API_KEY` (server-side) or a reachable Ollama endpoint. When offline or unconfigured, DeployMind falls back transparently to deterministic static/AST synthesis (`isDeterministicFallback: true`).
- **Sandbox Execution & Cloud Integrations**: Commands execute via `execFile` (`shell: false`) with sanitized environment variables, path confinement, timeouts, and strict binary allowlists. DeployMind does not claim live AWS/Kubernetes/Datadog/PagerDuty/Cloudflare API connections unless explicitly configured; deployment adapters analyze repository configuration files and logs locally.
