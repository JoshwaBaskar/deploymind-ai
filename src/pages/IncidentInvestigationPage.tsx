import React, { useEffect, useState } from 'react';
import { Activity, AlertOctagon, CheckCircle2, Plus } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { IncidentRow, MonitoringEndpoint, Project } from '../types/deploymind.ts';

function parseStringList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function IncidentInvestigationPage() {
  const { pushToast } = useToast();
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [endpoints, setEndpoints] = useState<MonitoringEndpoint[]>([]);
  const [selected, setSelected] = useState<IncidentRow | null>(null);

  const [title, setTitle] = useState('');
  const [projectId, setProjectId] = useState('');
  const [endpointId, setEndpointId] = useState('');
  const [logExcerpt, setLogExcerpt] = useState('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [error, setError] = useState('');

  const loadData = async (keepId?: number) => {
    setLoading(true);
    setError('');
    try {
      const [incRes, projRes, monRes] = await Promise.all([
        apiClient.get<{ incidents: IncidentRow[] }>('/incidents'),
        apiClient.get<{ projects: Project[] }>('/projects'),
        apiClient.get<{ endpoints: MonitoringEndpoint[] }>('/monitoring'),
      ]);
      setIncidents(incRes.data.incidents);
      setProjects(projRes.data.projects);
      setEndpoints(monRes.data.endpoints);
      if (incRes.data.incidents.length > 0) {
        const target =
          (keepId && incRes.data.incidents.find((i) => i.id === keepId)) ||
          (selected && incRes.data.incidents.find((i) => i.id === selected.id)) ||
          incRes.data.incidents[0];
        setSelected(target);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleInvestigate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const res = await apiClient.post<{ incident: IncidentRow }>('/incidents/investigate', {
        title: title.trim() || undefined,
        projectId: projectId ? Number(projectId) : null,
        endpointId: endpointId ? Number(endpointId) : null,
        logExcerpt: logExcerpt.trim() || undefined,
      });
      pushToast({
        title: 'Incident Investigation Opened',
        message: `Correlated signals for "${res.data.incident.title}".`,
        variant: 'info',
      });
      setTitle('');
      setLogExcerpt('');
      await loadData(res.data.incident.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (status: IncidentRow['status']) => {
    if (!selected) return;
    setUpdatingStatus(true);
    setError('');
    try {
      const res = await apiClient.patch<{ incident: IncidentRow }>(`/incidents/${selected.id}`, { status });
      setIncidents((prev) => prev.map((i) => (i.id === selected.id ? res.data.incident : i)));
      setSelected(res.data.incident);
      pushToast({ title: `Incident marked ${status}`, variant: 'success' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setUpdatingStatus(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Incident Investigation"
        description="Correlate live monitoring probe failures, open code defects, and production log excerpts into structured root-cause investigations and recovery playbooks."
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total Incidents"
          value={incidents.length}
          detail="Recorded investigations"
          icon={<AlertOctagon className="h-4 w-4" />}
        />
        <MetricCard
          label="Active / Open"
          value={incidents.filter((i) => i.status !== 'resolved').length}
          detail="Requires remediation"
          icon={<Activity className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="Critical Severity"
          value={incidents.filter((i) => i.severity === 'Critical' && i.status !== 'resolved').length}
          detail="Immediate triage"
          icon={<AlertOctagon className="h-4 w-4" />}
          accentClass="text-red-500"
        />
        <MetricCard
          label="Resolved"
          value={incidents.filter((i) => i.status === 'resolved').length}
          detail="Closed with recovery record"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
      </div>

      {/* Launch Investigation Form */}
      <SurfaceCard className="p-5">
        <form onSubmit={handleInvestigate} className="space-y-4">
          <div className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Start Production Incident Investigation
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Incident Summary
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. API 502 spike after release"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Correlated Project (Optional)
              </label>
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="">None selected</option>
                {projects.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Monitored Endpoint (Optional)
              </label>
              <select
                value={endpointId}
                onChange={(e) => setEndpointId(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="">None selected</option>
                {endpoints.map((ep) => (
                  <option key={ep.id} value={String(ep.id)}>
                    {ep.name} ({ep.last_status_code ?? 'Pending'})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Application / Container Log Excerpt (Secrets Automatically Redacted)
            </label>
            <textarea
              rows={3}
              value={logExcerpt}
              onChange={(e) => setLogExcerpt(e.target.value)}
              placeholder="Paste HTTP 5xx traces, OOMKilled logs, or database connection errors to correlate root cause..."
              className="w-full p-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{submitting ? 'Correlating Signals...' : 'Investigate & Correlate'}</span>
          </button>
        </form>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : incidents.length === 0 ? (
        <EmptyState
          icon={<AlertOctagon className="h-5 w-5" />}
          title="No incident records yet"
          description="Use the form above to correlate failed monitoring probes, open codebase issues, and log excerpts."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-5 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Incident Timeline ({incidents.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-[500px] overflow-y-auto">
              {incidents.map((inc) => (
                <button
                  key={inc.id}
                  type="button"
                  onClick={() => setSelected(inc)}
                  className={`w-full text-left px-5 py-3.5 space-y-1 transition-colors ${
                    selected?.id === inc.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">{inc.title}</span>
                    <WorkflowStatusLabel status={inc.status} />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      {inc.project_name || inc.endpoint_name || 'Reliability Check'} · {inc.started_at}
                    </span>
                    <SeverityLabel severity={inc.severity} />
                  </div>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selected && (
            <SurfaceCard className="lg:col-span-7 p-5 space-y-4 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-white/12 pb-4">
                <div>
                  <div className="flex items-center gap-2.5">
                    <SeverityLabel severity={selected.severity} />
                    <WorkflowStatusLabel status={selected.status} />
                  </div>
                  <h2 className="mt-1.5 font-display text-base font-semibold text-slate-900 dark:text-white">
                    {selected.title}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(['open', 'investigating', 'mitigated', 'resolved'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      disabled={updatingStatus || selected.status === st}
                      onClick={() => handleStatusChange(st)}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium capitalize transition-colors ${
                        selected.status === st
                          ? 'border-blue-500 bg-blue-600/10 text-[#263D65] dark:text-[#55D8E5]'
                          : 'border-slate-200 dark:border-white/12 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="font-semibold text-slate-500 dark:text-slate-400">Inferred Root Cause</div>
                <p className="mt-1 text-slate-800 dark:text-slate-100 leading-relaxed">{selected.root_cause}</p>
              </div>

              <div>
                <div className="font-semibold text-slate-500 dark:text-slate-400">Correlated Evidence Signals</div>
                <ul className="mt-1.5 list-disc pl-5 space-y-1 text-slate-700 dark:text-slate-300">
                  {parseStringList(selected.correlated_signals_json).map((sig, i) => (
                    <li key={i}>{sig}</li>
                  ))}
                </ul>
              </div>

              <div>
                <div className="font-semibold text-slate-500 dark:text-slate-400">Recovery Playbook Steps</div>
                <ol className="mt-1.5 list-decimal pl-5 space-y-1 text-slate-700 dark:text-slate-300">
                  {parseStringList(selected.recovery_steps_json).map((step, i) => (
                    <li key={i}>{step}</li>
                  ))}
                </ol>
              </div>
            </SurfaceCard>
          )}
        </div>
      )}
    </div>
  );
}
