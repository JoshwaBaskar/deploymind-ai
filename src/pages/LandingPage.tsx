import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  GitBranch,
  GitPullRequest,
  Layers,
  Lock,
  Moon,
  Pause,
  Play,
  Rocket,
  ShieldCheck,
  Sun,
  TerminalSquare,
} from 'lucide-react';
import { AtmosphericBackdrop } from '../components/DesignSystem.tsx';
import { useAuth } from '../context/AuthContext.tsx';

interface LandingPageProps {
  onGetStarted: (mode?: 'register' | 'login') => void;
}

const PREVIEW_STAGES = [
  {
    id: 'detect',
    label: '01. Detect',
    title: 'Python AST & JS Static Scanner',
    file: 'billing_service/runner.py',
    summary: 'Flagged subprocess.run(..., shell=True) and unpinned dependency warning.',
    lines: [
      { kind: 'ctx', text: 'def check_gateway(host: str) -> str:' },
      { kind: 'del', text: '    res = subprocess.run(["ping", "-c", "1", host], shell=True)' },
      { kind: 'ctx', text: '    return res.stdout.strip()' },
    ],
  },
  {
    id: 'diagnose',
    label: '02. Diagnose',
    title: 'Root-Cause & Security Reasoning',
    file: 'Root Cause Analysis · AST-PY-004',
    summary: 'Command invocation passes shell=True with dynamic host input, enabling command injection.',
    lines: [
      { kind: 'ctx', text: 'Agent: Bug Detection & Debugging Agent' },
      { kind: 'ctx', text: 'Confidence: 94% (Confirmed AST argument match)' },
      { kind: 'add', text: 'Fix Plan: Disable shell=True and pass explicit argument vector.' },
    ],
  },
  {
    id: 'repair',
    label: '03. Repair Diff',
    title: 'Isolated Branch Patch Generation',
    file: 'branch: deploymind/fix-runner',
    summary: 'Minimal single-line diff staged strictly on an isolated repair branch.',
    lines: [
      { kind: 'del', text: '-   res = subprocess.run(["ping", "-c", "1", host], shell=True)' },
      { kind: 'add', text: '+   res = subprocess.run(["ping", "-c", "1", host], shell=False)' },
      { kind: 'ctx', text: '    return res.stdout.strip()' },
    ],
  },
  {
    id: 'verify',
    label: '04. Verify & PR',
    title: 'Sandbox Suite & Pull Request',
    file: 'python3 -m unittest · exit 0',
    summary: 'Allowlisted test suite passed without regressions. Ready for human review & PR creation.',
    lines: [
      { kind: 'add', text: '$ python3 -m py_compile billing_service/runner.py  [PASS]' },
      { kind: 'add', text: '$ python3 -m unittest discover -s tests            [PASS 4/4]' },
      { kind: 'ctx', text: 'Human approval required before opening Pull Request.' },
    ],
  },
];

const FOURTEEN_AGENTS = [
  { name: 'Repository Intelligence', role: 'Scans stack, frameworks, manifests & build/test scripts' },
  { name: 'AI Code Review', role: 'Flags duplicated blocks, blocking I/O, logic & standards gaps' },
  { name: 'Bug & Stack-Trace Debugger', role: 'Runs AST/syntax checks and correlates logs to exact lines' },
  { name: 'Autonomous Repair', role: 'Stages minimal unified diffs on isolated repair branches' },
  { name: 'AI Test Generation', role: 'Drafts unit & regression suites separate from sandbox runs' },
  { name: 'Verification Runner', role: 'Executes allowlisted test suites with regression rollback' },
  { name: 'DevSecOps Intelligence', role: 'Scans secrets, injection sinks & redacts LLM prompts' },
  { name: 'Dependency Intelligence', role: 'Audits lockfiles, unpinned versions & known advisories' },
  { name: 'Architecture Explorer', role: 'Maps import graphs, API routes, coupling & SPOF risks' },
  { name: 'Deployment Intelligence', role: 'Audits 14 hosting adapters & diagnoses build logs' },
  { name: 'Release Risk Gate', role: 'Computes explainable 0–100 risk scores from real evidence' },
  { name: 'Production Reliability', role: 'Runs SSRF-safe health probes & correlates incident logs' },
  { name: 'Engineering Docs', role: 'Synthesizes Markdown overviews, API refs & release notes' },
  { name: 'Team & RBAC Agent', role: 'Enforces organization roles, repository ACLs & audit trails' },
];

const PLATFORMS = [
  'Vercel',
  'Render',
  'Netlify',
  'Cloudflare',
  'Railway',
  'Fly.io',
  'AWS',
  'Microsoft Azure',
  'Google Cloud',
  'Docker',
  'Docker Compose',
  'Kubernetes',
  'Terraform',
  'Serverless Framework',
];

const ACCESS_TIERS = [
  {
    name: 'Open Source Local',
    audience: 'For individual engineers & offline labs',
    price: '$0',
    cadence: 'Self-hosted via Docker or Node.js',
    points: [
      'Full Python AST & JS/TS static error detection',
      'Local Ollama inference with zero external API fees',
      'ZIP archive & local snippet workspace analysis',
      'Isolated branch diff verification & SQLite audit trail',
    ],
    cta: 'Start Local Workspace',
    mode: 'register' as const,
  },
  {
    name: 'Team Cloud Preview',
    audience: 'For engineering teams using GitHub Apps',
    price: '$0',
    cadence: 'Bring your own GitHub App credentials',
    featured: true,
    points: [
      'Multi-user isolated GitHub App OAuth & installation sync',
      'Organization & repository-level RBAC permission tiers',
      'Pull Request generation only after human review',
      'Production HTTP/HTTPS monitoring with SSRF guardrails',
    ],
    cta: 'Create Team Account',
    mode: 'register' as const,
  },
  {
    name: 'Enterprise Self-Managed',
    audience: 'For organizations running private infrastructure',
    price: 'BYO Infra',
    cadence: 'No paid SaaS billing plans required',
    points: [
      'Deploy on Cloud Run, Kubernetes, or private VPC',
      'AES-256-GCM token encryption & scrypt authentication',
      'Allowlisted container-isolated verification execution',
      'Exportable Markdown & structured security audit logs',
    ],
    cta: 'Sign In to Console',
    mode: 'login' as const,
  },
];

const FAQS = [
  {
    q: 'Does DeployMind AI require paid AI API keys or subscriptions?',
    a: 'No. DeployMind AI defaults to local Ollama inference (such as qwen2.5-coder:7b) and includes deterministic AST repair synthesis when offline. Optional Gemini server fallback can be enabled via environment variables, and there are no paid subscription tiers.',
  },
  {
    q: 'Will DeployMind AI ever push directly to my main or production branch?',
    a: 'Never. Proposed patches are staged exclusively on isolated deploymind/fix-* branches. Human approval is required to verify on the repair branch and again before opening a GitHub Pull Request.',
  },
  {
    q: 'How are multi-user GitHub repositories and team permissions isolated?',
    a: 'Each registered user authenticates their own GitHub account via OAuth and chooses specific repositories during GitHub App installation. Tokens are encrypted with AES-256-GCM at rest, and repository-level RBAC enforces viewer, engineer, maintainer, and admin boundaries.',
  },
  {
    q: 'What happens if a proposed repair breaks existing tests?',
    a: 'The Verification Agent executes allowlisted build and unit test commands after applying the patch on the isolated branch. If any check fails or introduces regressions, workspace changes are automatically rolled back and marked failed.',
  },
  {
    q: 'What external credentials are required for GitHub features?',
    a: 'To enable live GitHub OAuth, repository syncing, and Pull Request creation, the host environment needs GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, and GITHUB_WEBHOOK_SECRET. ZIP uploads, sample repositories, AST scanning, deployment inspection, and monitoring work immediately without GitHub credentials.',
  },
];

export function LandingPage({ onGetStarted }: LandingPageProps) {
  const { theme, toggleTheme } = useAuth();
  const [activeStageIdx, setActiveStageIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const [openFaqIdx, setOpenFaqIdx] = useState<number | null>(0);

  useEffect(() => {
    if (!autoPlay) return;
    const timer = window.setInterval(() => {
      setActiveStageIdx((prev) => (prev + 1) % PREVIEW_STAGES.length);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [autoPlay]);

  const activeStage = PREVIEW_STAGES[activeStageIdx];

  return (
    <div className="relative min-h-screen dm-hero-canvas text-[#172B46] dark:text-[#F8FAFC]">
      <AtmosphericBackdrop variant="hero" />

      {/* 3-Zone Glass Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b dm-glass-nav">
        <div className="max-w-7xl mx-auto h-16 px-4 sm:px-8 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] whitespace-nowrap shrink-0"
          >
            DeployMind AI
          </a>

          <nav
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-200/80"
            aria-label="Landing navigation"
          >
            <a href="#platform" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap shrink-0">
              Platform
            </a>
            <a href="#workflow" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap shrink-0">
              Agents
            </a>
            <a href="#platforms" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap shrink-0">
              Platforms
            </a>
            <a href="#access" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap shrink-0">
              Access
            </a>
            <a href="#faq" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap shrink-0">
              FAQ
            </a>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => onGetStarted('register')}
              className="px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium whitespace-nowrap shrink-0"
            >
              Get Started
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="relative z-10">
        {/* Hero Section */}
        <section className="max-w-7xl mx-auto px-4 sm:px-8 pt-14 pb-20 lg:pt-20 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <div className="text-xs font-semibold text-[#263D65] dark:text-[#55D8E5] tracking-wide">
                Autonomous Software Reliability Platform · Detect. Diagnose. Repair. Deploy. Trust.
              </div>
              <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] leading-[1.12] [text-wrap:balance]">
                Ship Better Software. Automatically.
              </h1>
              <p className="text-base sm:text-lg text-slate-700 dark:text-slate-200/85 leading-relaxed max-w-xl">
                An all-in-one autonomous engineering intelligence platform with 14 specialized agents that review code, pinpoint bugs, stage verified branch repairs, assess release risk, and monitor production health.
              </p>

              <div className="pt-2 flex flex-wrap items-center gap-3.5">
                <button
                  type="button"
                  onClick={() => onGetStarted('register')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg dm-btn-primary text-sm font-medium whitespace-nowrap"
                >
                  <span>Get Started</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                <a
                  href="#platform"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg dm-glass hover:border-[#36C6C9]/45 text-[#172B46] dark:text-[#F8FAFC] text-sm font-medium transition-colors whitespace-nowrap"
                >
                  <span>Explore Platform</span>
                </a>
                <button
                  type="button"
                  onClick={() => onGetStarted('login')}
                  className="px-3 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-200/85 hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors whitespace-nowrap"
                >
                  Sign In
                </button>
              </div>

              <div className="pt-4 border-t border-[#263D65]/15 dark:border-white/15 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-200/80">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span>14 Coordinated Agents</span>
                  <span aria-hidden="true">·</span>
                  <span>Multi-User GitHub OAuth</span>
                  <span aria-hidden="true">·</span>
                  <span>14 Deployment Adapters</span>
                </div>
                <button
                  type="button"
                  onClick={toggleTheme}
                  aria-label="Toggle color theme"
                  className="inline-flex items-center gap-1.5 text-[#172B46] dark:text-[#D9E99B] hover:opacity-80 whitespace-nowrap font-medium"
                >
                  {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
                  <span>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</span>
                </button>
              </div>
            </div>

            {/* Floating Glassmorphism Interactive Product Preview */}
            <div className="lg:col-span-6 relative">
              <div className="rounded-2xl dm-glass-strong overflow-hidden">
                <div className="px-4 py-3 border-b border-[#263D65]/12 dark:border-white/12 bg-white/50 dark:bg-[#172B46]/55 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Pipeline preview stages">
                    {PREVIEW_STAGES.map((st, idx) => (
                      <button
                        key={st.id}
                        type="button"
                        role="tab"
                        aria-selected={idx === activeStageIdx}
                        onClick={() => {
                          setActiveStageIdx(idx);
                          setAutoPlay(false);
                        }}
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                          idx === activeStageIdx
                            ? 'bg-gradient-to-r from-[#36C6C9] to-[#263D65] text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-300 hover:text-[#172B46] dark:hover:text-white'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAutoPlay((p) => !p)}
                    aria-label={autoPlay ? 'Pause preview cycle' : 'Resume preview cycle'}
                    className="inline-flex items-center gap-1 text-[11px] font-mono text-slate-600 dark:text-[#55D8E5] hover:opacity-80"
                  >
                    {autoPlay ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    <span>{autoPlay ? 'Auto' : 'Paused'}</span>
                  </button>
                </div>

                <div className="p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">{activeStage.title}</div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-slate-300/85">{activeStage.summary}</p>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-[#55D8E5]">{activeStage.file}</span>
                  </div>

                  <div
                    key={activeStage.id}
                    className="rounded-xl border border-white/12 bg-[#0f1d33]/95 p-4 font-mono text-xs space-y-1.5 overflow-x-auto animate-page-enter"
                  >
                    {activeStage.lines.map((line, i) => (
                      <div
                        key={i}
                        className={
                          line.kind === 'add'
                            ? 'text-[#36C6C9] bg-[#36C6C9]/14 px-2 py-0.5 rounded'
                            : line.kind === 'del'
                            ? 'text-[#EC4D9B] bg-[#EC4D9B]/14 px-2 py-0.5 rounded'
                            : 'text-slate-200 px-2 py-0.5'
                        }
                      >
                        {line.text}
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300/80 pt-1">
                    <span>Production branches are never edited without human approval</span>
                    <span className="font-mono text-[#263D65] dark:text-[#55D8E5] tabular-nums">
                      Step {activeStageIdx + 1} / {PREVIEW_STAGES.length}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Architecture & Features Section */}
        <section id="platform" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-8 space-y-12">
            <div className="max-w-2xl">
              <div className="text-xs font-semibold text-[#9749D5] dark:text-[#55D8E5]">Platform Architecture</div>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#172B46] dark:text-[#F8FAFC] [text-wrap:balance]">
                Reliability engineering across development, CI/CD, and production
              </h2>
              <p className="mt-3 text-sm text-slate-700 dark:text-slate-200/80 leading-relaxed">
                DeployMind AI complements your GitHub Actions workflows and hosting providers with fourteen coordinated diagnostic, testing, security, architecture, and verification agents.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              <div className="p-6 rounded-xl dm-glass dm-card-hover space-y-3">
                <TerminalSquare className="h-5 w-5 text-[#36C6C9]" />
                <h3 className="font-display text-base font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  01. Code &amp; Security Intelligence
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  Python AST and JS/TS scanners identify syntax faults, command injection, unpinned dependencies, architecture coupling, and missing environment variables before merge.
                </p>
              </div>
              <div className="p-6 rounded-xl dm-glass dm-card-hover space-y-3">
                <GitPullRequest className="h-5 w-5 text-[#9749D5] dark:text-[#55D8E5]" />
                <h3 className="font-display text-base font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  02. Branch Repairs &amp; Test Sandbox
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  Prepares minimal unified diffs on isolated repair branches, generates unit tests, executes allowlisted suites, scores release risk, and opens Pull Requests after approval.
                </p>
              </div>
              <div className="p-6 rounded-xl dm-glass dm-card-hover space-y-3">
                <Activity className="h-5 w-5 text-[#EC4D9B] dark:text-[#D9E99B]" />
                <h3 className="font-display text-base font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  03. Production Reliability &amp; Docs
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  Probes public HTTP/HTTPS health endpoints with SSRF protection, correlates probe failures with runtime logs into incidents, and generates repository Markdown documentation.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* 14-Agent Workflow & Registry Strip */}
        <section id="workflow" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-8 space-y-12">
            <div className="max-w-2xl">
              <div className="text-xs font-semibold text-[#263D65] dark:text-[#36C6C9]">Autonomous Lifecycle</div>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#172B46] dark:text-[#F8FAFC] [text-wrap:balance]">
                Fourteen specialized agents coordinated with human checkpoints
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  step: '01',
                  title: 'Connect Repository',
                  desc: 'Authorize personal or org repositories via GitHub App OAuth or upload a local ZIP workspace.',
                  icon: GitBranch,
                },
                {
                  step: '02',
                  title: 'Diagnose & Map',
                  desc: 'Static AST checks, code review, dependency audits, and architecture graphs pinpoint exact risks.',
                  icon: Bot,
                },
                {
                  step: '03',
                  title: 'Verify in Isolation',
                  desc: 'Apply diffs on an isolated branch and execute allowlisted compile and unit test suites.',
                  icon: CheckCircle2,
                },
                {
                  step: '04',
                  title: 'Gate & Open PR',
                  desc: 'Inspect explainable release risk scores, diffs, and logs, then open a documented Pull Request.',
                  icon: Rocket,
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.step} className="p-5 rounded-xl dm-glass dm-card-hover space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-mono text-slate-500 dark:text-[#55D8E5]">
                      <span>{item.step}</span>
                      <Icon className="h-4 w-4 text-[#36C6C9]" />
                    </div>
                    <h3 className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">{item.title}</h3>
                    <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">{item.desc}</p>
                  </div>
                );
              })}
            </div>

            {/* 14-Agent Registry Grid */}
            <div className="p-6 rounded-2xl dm-glass-strong space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="text-xs font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  Central Orchestrator · 14 Registered Agents
                </div>
                <div className="text-xs font-mono text-[#263D65] dark:text-[#55D8E5]">
                  Boundary-Enforced Execution
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
                {FOURTEEN_AGENTS.map((agent, idx) => (
                  <div
                    key={agent.name}
                    className="p-3 rounded-xl border border-[#263D65]/12 dark:border-white/12 bg-white/75 dark:bg-[#172B46]/55 space-y-1.5"
                  >
                    <div className="text-[11px] font-mono text-[#263D65] dark:text-[#36C6C9] tabular-nums">
                      {String(idx + 1).padStart(2, '0')}
                    </div>
                    <div className="text-xs font-semibold text-[#172B46] dark:text-[#F8FAFC] truncate">{agent.name}</div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300/80 leading-relaxed">{agent.role}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Multi-User GitHub Integration & 14 Deployment Platforms */}
        <section id="platforms" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-8 grid grid-cols-1 lg:grid-cols-2 gap-10 items-start">
            <div className="p-6 rounded-xl dm-glass space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#263D65] dark:text-[#55D8E5]">
                <GitBranch className="h-4 w-4 text-[#36C6C9]" />
                <span>Multi-Tenant GitHub App Integration</span>
              </div>
              <h3 className="font-display text-xl font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                Isolated per-user repository authorization
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                Every developer connects their own GitHub account and explicitly chooses which repositories to authorize. Installation access tokens are minted server-side on demand using RS256 App JWTs and never exposed to browsers or AI models.
              </p>
              <div className="pt-2 text-xs text-slate-700 dark:text-slate-200/90 space-y-1.5">
                <div>· OAuth state bound to HttpOnly SameSite=None browser cookie</div>
                <div>· HMAC-SHA256 webhook verification with delivery deduplication</div>
                <div>· Per-user AES-256-GCM encrypted token storage &amp; clean disconnect</div>
              </div>
            </div>

            <div className="p-6 rounded-xl dm-glass space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#9749D5] dark:text-[#EC4D9B]">
                <Layers className="h-4 w-4" />
                <span>Supported Deployment Platforms (14)</span>
              </div>
              <h3 className="font-display text-xl font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                Provider-independent configuration intelligence
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                Detects build commands, runtime requirements, missing environment variable names, and multi-provider ambiguity across 14 cloud, container, and IaC platforms.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                {PLATFORMS.map((platform) => (
                  <div
                    key={platform}
                    className="px-3 py-2 rounded-lg border border-[#263D65]/12 dark:border-white/12 bg-white/75 dark:bg-[#172B46]/60 text-xs font-medium text-[#172B46] dark:text-slate-200 truncate"
                  >
                    {platform}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Honest Deployment & Access Tiers */}
        <section id="access" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-8 space-y-10">
            <div className="max-w-2xl">
              <div className="text-xs font-semibold text-[#263D65] dark:text-[#36C6C9]">Deployment &amp; Access Options</div>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#172B46] dark:text-[#F8FAFC] [text-wrap:balance]">
                Transparent self-hosted and preview access
              </h2>
              <p className="mt-2 text-sm text-slate-700 dark:text-slate-200/80 leading-relaxed">
                DeployMind AI does not lock core reliability workflows behind invented paid plans or subscriptions. Run locally with Ollama or connect your own GitHub App credentials.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {ACCESS_TIERS.map((tier) => (
                <div
                  key={tier.name}
                  className={`p-6 rounded-xl flex flex-col justify-between gap-6 ${
                    tier.featured ? 'dm-glass-strong' : 'dm-glass'
                  }`}
                >
                  <div className="space-y-4">
                    <div>
                      <h3 className="font-display text-base font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                        {tier.name}
                      </h3>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-300/80">{tier.audience}</p>
                    </div>

                    <div className="pt-2 border-t border-[#263D65]/12 dark:border-white/12">
                      <div className="font-display text-2xl font-semibold text-[#172B46] dark:text-[#F8FAFC] tabular-nums">
                        {tier.price}
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-300/75">{tier.cadence}</div>
                    </div>

                    <ul className="space-y-2 text-xs text-slate-700 dark:text-slate-200/90">
                      {tier.points.map((pt) => (
                        <li key={pt} className="flex items-start gap-2">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#36C6C9] shrink-0 mt-0.5" />
                          <span>{pt}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    onClick={() => onGetStarted(tier.mode)}
                    className={`w-full py-2.5 px-4 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      tier.featured
                        ? 'dm-btn-primary'
                        : 'border border-[#263D65]/15 dark:border-white/15 bg-white/70 dark:bg-white/5 text-[#172B46] dark:text-[#F8FAFC] hover:bg-white dark:hover:bg-white/10'
                    }`}
                  >
                    {tier.cta}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Security Section */}
        <section id="security" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-8 space-y-8">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div className="max-w-2xl">
                <div className="flex items-center gap-2 text-xs font-semibold text-teal-700 dark:text-[#36C6C9]">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Security by Design</span>
                </div>
                <h2 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  Built with strict guardrails for untrusted code
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onGetStarted('register')}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg dm-btn-primary text-xs font-medium shrink-0 whitespace-nowrap"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Create Workspace Account</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-5 rounded-xl dm-glass space-y-2">
                <div className="font-semibold text-[#172B46] dark:text-[#F8FAFC]">Secret Redaction &amp; Delimiting</div>
                <p className="text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  API keys, tokens, and private keys are redacted before storage or LLM prompts. Repository snippets are wrapped in untrusted data delimiters.
                </p>
              </div>
              <div className="p-5 rounded-xl dm-glass space-y-2">
                <div className="font-semibold text-[#172B46] dark:text-[#F8FAFC]">Allowlisted Sandboxed Execution</div>
                <p className="text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  Verification runs via direct binary execution (<code className="font-mono">shell: false</code>) with workspace path confinement and timeouts.
                </p>
              </div>
              <div className="p-5 rounded-xl dm-glass space-y-2">
                <div className="font-semibold text-[#172B46] dark:text-[#F8FAFC]">SSRF &amp; Multi-Tenant RBAC</div>
                <p className="text-slate-600 dark:text-slate-300/85 leading-relaxed">
                  Health checks block loopback and private metadata IPs. Every API and repository action enforces strict per-user and RBAC checks.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ Section */}
        <section id="faq" className="border-t border-[#263D65]/12 dark:border-white/12 py-20">
          <div className="max-w-4xl mx-auto px-4 sm:px-8 space-y-8">
            <div>
              <div className="text-xs font-semibold text-[#263D65] dark:text-[#55D8E5]">Frequently Asked Questions</div>
              <h2 className="mt-2 font-display text-2xl sm:text-3xl font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                Architecture, credentials, and safety answers
              </h2>
            </div>

            <div className="divide-y divide-[#263D65]/12 dark:divide-white/10 rounded-xl dm-glass overflow-hidden">
              {FAQS.map((item, idx) => {
                const isOpen = openFaqIdx === idx;
                return (
                  <div key={item.q}>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaqIdx(isOpen ? null : idx)}
                      className="w-full px-5 py-4 text-left flex items-center justify-between gap-4 hover:bg-slate-100/60 dark:hover:bg-white/6 transition-colors"
                    >
                      <span className="text-sm font-medium text-[#172B46] dark:text-[#F8FAFC]">{item.q}</span>
                      <ChevronDown
                        className={`h-4 w-4 text-slate-400 shrink-0 transition-transform ${
                          isOpen ? 'rotate-180 text-[#36C6C9]' : ''
                        }`}
                      />
                    </button>
                    {isOpen && (
                      <div className="px-5 pb-4 text-xs text-slate-600 dark:text-slate-300/85 leading-relaxed">
                        {item.a}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 border-t dm-glass-nav py-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-slate-600 dark:text-slate-300/80">
          <div>
            <span className="font-display font-semibold text-[#172B46] dark:text-[#F8FAFC]">DeployMind AI</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>Detect. Diagnose. Repair. Deploy. Trust.</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a href="#platform" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors">
              Platform
            </a>
            <a href="#workflow" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors">
              Agents
            </a>
            <a href="#platforms" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors">
              Deployment Adapters
            </a>
            <a href="#access" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors">
              Access
            </a>
            <a href="#faq" className="hover:text-[#172B46] dark:hover:text-[#55D8E5] transition-colors">
              FAQ
            </a>
            <button
              type="button"
              onClick={() => onGetStarted('login')}
              className="text-[#263D65] dark:text-[#55D8E5] hover:underline font-medium"
            >
              Sign In
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
