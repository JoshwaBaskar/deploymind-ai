import React, { useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Info, RefreshCw, Rocket } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { DeploymentCheck, DeploymentConfig } from '../types/deploymind.ts';

const PRIMARY_PROVIDERS = [
  { id: 'Vercel', subtitle: 'vercel.json & Edge config' },
  { id: 'Render', subtitle: 'render.yaml services' },
  { id: 'Netlify', subtitle: 'netlify.toml & redirects' },
  { id: 'Cloudflare', subtitle: 'wrangler.toml / Workers' },
  { id: 'Railway', subtitle: 'railway.json / Procfile' },
  { id: 'Fly.io', subtitle: 'fly.toml & regions' },
  { id: 'AWS', subtitle: 'ECS, App Runner, SAM' },
  { id: 'Microsoft Azure', shortLabel: 'Azure', subtitle: 'azure.yaml / App Service' },
  { id: 'Google Cloud', subtitle: 'app.yaml / Cloud Run' },
  { id: 'Docker', subtitle: 'Dockerfile & healthcheck' },
  { id: 'Kubernetes', subtitle: 'k8s manifests & probes' },
];

const EXTRA_ADAPTERS = ['Docker Compose', 'Terraform', 'Serverless Framework'];

function parseList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function DeploymentIntelligencePage() {
  const { pushToast } = useToast();
  const [deployments, setDeployments] = useState<DeploymentConfig[]>([]);
  const [selected, setSelected] = useState<DeploymentConfig | null>(null);
  const [checks, setChecks] = useState<DeploymentCheck[]>([]);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [deployLogs, setDeployLogs] = useState('');
  const [analyzingLogs, setAnalyzingLogs] = useState(false);
  const [logReport, setLogReport] = useState<{
    summary: string;
    detectedIssues: Array<{ pattern: string; cause: string; recommendation: string }>;
  } | null>(null);
  const [error, setError] = useState('');

  const selectDeployment = async (dep: DeploymentConfig) => {
    setSelected(dep);
    try {
      const res = await apiClient.get<{ deployment: DeploymentConfig; checks: DeploymentCheck[] }>(
        `/projects/${dep.project_id}/deployment`
      );
      setChecks(res.data.checks);
    } catch {
      setChecks([]);
    }
  };

  const loadDeployments = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ deployments: DeploymentConfig[] }>('/deployments');
      setDeployments(res.data.deployments);
      if (res.data.deployments.length > 0) {
        const keep = selected
          ? res.data.deployments.find((d) => d.project_id === selected.project_id) || res.data.deployments[0]
          : res.data.deployments[0];
        await selectDeployment(keep);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDeployments();
  }, []);

  const handleReanalyze = async () => {
    if (!selected) return;
    setAnalyzing(true);
    setError('');
    try {
      await apiClient.post(`/projects/${selected.project_id}/deployment/analyze`);
      pushToast({
        title: 'Deployment Configuration Re-scanned',
        message: `Updated readiness score and checks for ${selected.project_name}.`,
        variant: 'success',
      });
      await loadDeployments();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAnalyzeDeployLogs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !deployLogs.trim()) return;
    setAnalyzingLogs(true);
    setError('');
    try {
      const res = await apiClient.post(`/projects/${selected.project_id}/deployment/analyze-logs`, {
        logs: deployLogs,
      });
      setLogReport(res.data);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzingLogs(false);
    }
  };

  const detectedSet = new Set<string>(
    selected ? [selected.provider, ...parseList(selected.detected_providers_json)] : []
  );
  const envVars = selected ? parseList(selected.required_env_vars_json) : [];
  const warnings = selected ? parseList(selected.warnings_json) : [];
  const configFiles = selected ? parseList(selected.config_files_json) : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Deployment Intelligence"
        description="Platform-agnostic deployment configuration inspection across 14 cloud, PaaS, container, and infrastructure-as-code providers. Environment variable values are redacted automatically."
      />

      <ErrorBanner message={error} />

      {/* Honest Static Detection vs Live Cloud Integration Distinction */}
      <SurfaceCard className="p-4 flex items-start gap-3">
        <Info className="h-4 w-4 text-blue-500 shrink-0 mt-0.5" />
        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <strong className="text-slate-900 dark:text-white">Static Configuration Analysis vs. Live Cloud Integration:</strong>{' '}
          Provider readiness below is derived by inspecting committed manifests (e.g., <code className="font-mono">Dockerfile</code>,{' '}
          <code className="font-mono">vercel.json</code>, <code className="font-mono">render.yaml</code>,{' '}
          <code className="font-mono">fly.toml</code>, Kubernetes YAML). Live cloud provider deployment triggers are not connected unless triggered externally via your CI/CD pipeline.
        </div>
      </SurfaceCard>

      {/* Provider Cards Grid */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            Supported Cloud &amp; Runtime Providers ({PRIMARY_PROVIDERS.length + EXTRA_ADAPTERS.length} Adapters)
          </span>
          <span className="text-slate-500 dark:text-slate-400">
            Also supports: {EXTRA_ADAPTERS.join(' · ')}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {PRIMARY_PROVIDERS.map((p) => {
            const isDetected = detectedSet.has(p.id) || (p.shortLabel ? detectedSet.has(p.shortLabel) : false);
            return (
              <div
                key={p.id}
                className={`p-3 rounded-xl border transition-colors ${
                  isDetected
                    ? 'border-blue-500/60 bg-blue-50/70 dark:border-blue-500/50 dark:bg-blue-500/10'
                    : 'border-slate-200 bg-white dark:border-white/12 dark:bg-[#172B46]/65'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {p.shortLabel || p.id}
                  </span>
                  {isDetected ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                  ) : (
                    <Cloud className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  )}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 truncate">{p.subtitle}</div>
                <div
                  className={`mt-1.5 text-[10px] font-medium ${
                    isDetected ? 'text-[#263D65] dark:text-[#55D8E5]' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  {isDetected ? 'Detected in Config' : 'Adapter Ready'}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : deployments.length === 0 ? (
        <EmptyState
          icon={<Rocket className="h-5 w-5" />}
          title="No deployment configurations analyzed yet"
          description="Run analysis on a project workspace to inspect build commands, runtime requirements, and cloud readiness checks."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-4 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Analyzed Projects ({deployments.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {deployments.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => selectDeployment(d)}
                  className={`w-full text-left px-5 py-3.5 flex items-center justify-between gap-2 transition-colors ${
                    selected?.id === d.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-white truncate">
                      {d.project_name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{d.provider}</div>
                  </div>
                  <span className="font-mono text-xs font-semibold text-[#263D65] dark:text-[#55D8E5] tabular-nums shrink-0">
                    {d.readiness_score}/100
                  </span>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selected && (
            <div className="lg:col-span-8 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <MetricCard
                  label="Detected Target"
                  value={selected.provider}
                  detail="Static config inference"
                  icon={<Cloud className="h-4 w-4" />}
                />
                <MetricCard
                  label="Readiness Score"
                  value={`${selected.readiness_score}/100`}
                  detail={`${checks.filter((c) => c.status === 'pass').length} of ${checks.length} checks passed`}
                  icon={<Rocket className="h-4 w-4" />}
                  accentClass={selected.readiness_score >= 80 ? 'text-emerald-500' : 'text-amber-500'}
                />
                <MetricCard
                  label="Config Warnings"
                  value={warnings.length}
                  detail={`${envVars.length} required env var name(s)`}
                  icon={<Info className="h-4 w-4" />}
                  accentClass={warnings.length > 0 ? 'text-amber-500' : 'text-emerald-500'}
                />
              </div>

              <SurfaceCard className="p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                      {selected.project_name} — Build &amp; Runtime Profile
                    </h2>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Detected Provider: <strong className="text-slate-900 dark:text-white">{selected.provider}</strong>{' '}
                      · Configuration Mode: Static File Inspection
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleReanalyze}
                    disabled={analyzing}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${analyzing ? 'animate-spin' : ''}`} />
                    <span>{analyzing ? 'Scanning...' : 'Re-scan Config'}</span>
                  </button>
                </div>

                {selected.ambiguity_notes && (
                  <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200">
                    {selected.ambiguity_notes}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                  <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                    <div className="text-slate-500 dark:text-slate-400">Build Command</div>
                    <div className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                      {selected.build_command || 'Not detected'}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                    <div className="text-slate-500 dark:text-slate-400">Output Directory / Artifact</div>
                    <div className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                      {selected.output_directory || 'Not detected'}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                    <div className="text-slate-500 dark:text-slate-400">Runtime Environment</div>
                    <div className="mt-1 text-slate-900 dark:text-slate-100">{selected.runtime_info}</div>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                    <div className="text-slate-500 dark:text-slate-400">Configuration Files</div>
                    <div className="mt-1 font-mono text-slate-900 dark:text-slate-100">
                      {configFiles.join(', ') || 'None detected'}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                    Required Environment Variable Names (Values Redacted)
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12 text-xs font-mono text-slate-700 dark:text-slate-300">
                    {envVars.join(', ') || 'No environment variable references detected'}
                  </div>
                </div>

                {warnings.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                      Configuration Warnings
                    </div>
                    <ul className="list-disc pl-5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                      {warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </SurfaceCard>

              <SurfaceCard className="overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Readiness Checks &amp; Recommendations ({checks.length})
                </div>
                <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                  {checks.map((c) => (
                    <div key={c.id} className="px-5 py-3.5 flex items-start justify-between gap-4 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white">{c.check_name}</div>
                        <div className="mt-0.5 text-slate-500 dark:text-slate-400">{c.message}</div>
                        {c.recommendation && (
                          <div className="mt-1 text-[#263D65] dark:text-[#55D8E5]">{c.recommendation}</div>
                        )}
                      </div>
                      <WorkflowStatusLabel status={c.status} />
                    </div>
                  ))}
                </div>
              </SurfaceCard>

              <SurfaceCard className="p-5 space-y-3">
                <div className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Deployment &amp; Build Log Analyzer
                </div>
                <form onSubmit={handleAnalyzeDeployLogs} className="space-y-3">
                  <textarea
                    rows={3}
                    value={deployLogs}
                    onChange={(e) => setDeployLogs(e.target.value)}
                    placeholder="Paste failed CI build logs, container OOM/ENOSPC errors, or port binding failures..."
                    className="w-full p-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs font-mono text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    disabled={analyzingLogs || !deployLogs.trim()}
                    className="px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
                  >
                    {analyzingLogs ? 'Analyzing Logs...' : 'Analyze Deployment Logs'}
                  </button>
                </form>
                {logReport && (
                  <div className="p-3.5 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs space-y-2">
                    <div className="font-semibold text-slate-900 dark:text-white">{logReport.summary}</div>
                    {logReport.detectedIssues.map((di, idx) => (
                      <div key={idx} className="pt-2 border-t border-slate-200 dark:border-white/12">
                        <div className="font-semibold text-amber-600 dark:text-amber-400">{di.pattern}</div>
                        <div className="text-slate-600 dark:text-slate-300 mt-0.5">{di.cause}</div>
                        <div className="text-[#263D65] dark:text-[#55D8E5] mt-0.5">{di.recommendation}</div>
                      </div>
                    ))}
                  </div>
                )}
              </SurfaceCard>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
