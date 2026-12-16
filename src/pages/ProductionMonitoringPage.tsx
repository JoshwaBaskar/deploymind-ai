import React, { useEffect, useState } from 'react';
import { Activity, AlertTriangle, Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { MonitorHealthLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { MonitoringEndpoint, MonitoringResult } from '../types/deploymind.ts';

const HISTORY_PAGE_SIZE = 10;

export function ProductionMonitoringPage() {
  const { pushToast } = useToast();
  const [endpoints, setEndpoints] = useState<MonitoringEndpoint[]>([]);
  const [selected, setSelected] = useState<MonitoringEndpoint | null>(null);
  const [history, setHistory] = useState<MonitoringResult[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [intervalSec, setIntervalSec] = useState(60);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<MonitoringEndpoint | null>(null);
  const [error, setError] = useState('');

  const selectEndpoint = async (ep: MonitoringEndpoint) => {
    setSelected(ep);
    setHistoryPage(1);
    try {
      const res = await apiClient.get<{ endpoint: MonitoringEndpoint; history: MonitoringResult[] }>(
        `/monitoring/${ep.id}/history`
      );
      setSelected(res.data.endpoint);
      setHistory(res.data.history);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const loadEndpoints = async () => {
    try {
      const res = await apiClient.get<{ endpoints: MonitoringEndpoint[] }>('/monitoring');
      setEndpoints(res.data.endpoints);
      if (res.data.endpoints.length > 0 && !selected) {
        await selectEndpoint(res.data.endpoints[0]);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEndpoints();
  }, []);

  const handleAddEndpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post<{ endpoint: MonitoringEndpoint }>('/monitoring', {
        name,
        url,
        intervalSec,
      });
      setName('');
      setUrl('');
      pushToast({ title: 'Monitor Added', message: `Probed ${res.data.endpoint.name}.`, variant: 'success' });
      await loadEndpoints();
      await selectEndpoint(res.data.endpoint);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleProbeNow = async (id: number) => {
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post<{ endpoint: MonitoringEndpoint }>(`/monitoring/${id}/probe`);
      pushToast({
        title: 'Probe Completed',
        message: `HTTP ${res.data.endpoint.last_status_code ?? 'ERR'} · ${res.data.endpoint.last_response_ms ?? 0} ms`,
        variant: 'info',
      });
      await loadEndpoints();
      await selectEndpoint(res.data.endpoint);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiClient.delete(`/monitoring/${deleteTarget.id}`);
      pushToast({ title: `Removed monitor ${deleteTarget.name}`, variant: 'info' });
      setDeleteTarget(null);
      setSelected(null);
      setHistory([]);
      await loadEndpoints();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const chartData = [...history]
    .reverse()
    .map((h, idx) => ({
      probe: `#${idx + 1}`,
      latencyMs: h.response_ms,
    }));

  const incidents = history.filter((h) => h.ok === 0);
  const healthyCount = endpoints.filter(
    (e) => e.last_checked_at && e.last_status_code !== null && e.last_status_code < 400 && (e.last_response_ms ?? 0) <= 1500
  ).length;
  const avgUptime = endpoints.length
    ? Math.round((endpoints.reduce((acc, e) => acc + e.uptime_pct, 0) / endpoints.length) * 10) / 10
    : 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Production Monitoring"
        description="Safe HTTP/HTTPS endpoint availability probing with SSRF protections, latency tracking, failed check history, and non-destructive recovery guidance."
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Monitored Endpoints"
          value={endpoints.length}
          detail="Active health check targets"
          icon={<Server className="h-4 w-4" />}
        />
        <MetricCard
          label="Healthy Services"
          value={`${healthyCount}/${endpoints.length}`}
          detail="2xx/3xx status under 1.5s"
          icon={<Activity className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
        <MetricCard
          label="Average Availability"
          value={endpoints.length ? `${avgUptime}%` : '—'}
          detail="Rolling probe uptime"
          icon={<Activity className="h-4 w-4" />}
        />
        <MetricCard
          label="Failed Checks (Selected)"
          value={incidents.length}
          detail={selected ? `For ${selected.name}` : 'Select an endpoint'}
          icon={<AlertTriangle className="h-4 w-4" />}
          accentClass={incidents.length > 0 ? 'text-red-500' : 'text-emerald-500'}
        />
      </div>

      {/* Add Health URL Form */}
      <SurfaceCard className="p-5">
        <form onSubmit={handleAddEndpoint} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Service Name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Public API Health"
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="md:col-span-5">
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Public HTTPS / HTTP URL
            </label>
            <input
              type="url"
              required
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://httpbin.org/status/200"
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
              Interval (sec)
            </label>
            <input
              type="number"
              min={30}
              max={3600}
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs tabular-nums text-slate-900 dark:text-slate-100"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={busy}
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{busy ? 'Probing...' : 'Add Monitor'}</span>
            </button>
          </div>
        </form>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : endpoints.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-5 w-5" />}
          title="No health endpoints registered"
          description="Add a public HTTP or HTTPS endpoint above to measure real response latency, status codes, and availability trends."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-5 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Monitored Services ({endpoints.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {endpoints.map((ep) => (
                <div
                  key={ep.id}
                  className={`px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                    selected?.id === ep.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => selectEndpoint(ep)}
                    className="text-left min-w-0 flex-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-white truncate">{ep.name}</span>
                      <MonitorHealthLabel
                        statusCode={ep.last_status_code}
                        responseMs={ep.last_response_ms}
                        lastCheckedAt={ep.last_checked_at}
                      />
                    </div>
                    <div className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400 truncate">{ep.url}</div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      HTTP {ep.last_status_code ?? '—'} · {ep.last_response_ms ?? '—'} ms · Uptime {ep.uptime_pct}%
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleProbeNow(ep.id)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Probe</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(ep)}
                      aria-label={`Remove ${ep.name}`}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </SurfaceCard>

          <div className="lg:col-span-7 space-y-4">
            {selected && (
              <>
                <SurfaceCard className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div>
                      <div className="flex items-center gap-3">
                        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                          {selected.name} — Response Time
                        </h2>
                        <MonitorHealthLabel
                          statusCode={selected.last_status_code}
                          responseMs={selected.last_response_ms}
                          lastCheckedAt={selected.last_checked_at}
                        />
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        Rolling uptime: {selected.uptime_pct}% · Interval: {selected.interval_sec}s · Last checked:{' '}
                        {selected.last_checked_at ? new Date(selected.last_checked_at).toLocaleString() : 'Never'}
                      </div>
                    </div>
                    <Activity className="h-4 w-4 text-blue-500" />
                  </div>

                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={chartData}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.14)" />
                        <XAxis dataKey="probe" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                        <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} unit=" ms" />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#0d1322',
                            borderColor: '#1d2940',
                            borderRadius: '8px',
                            color: '#f8fafc',
                            fontSize: '12px',
                          }}
                        />
                        <Line type="monotone" dataKey="latencyMs" stroke="#3b82f6" strokeWidth={2} dot />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </SurfaceCard>

                {incidents.length > 0 && (
                  <SurfaceCard className="overflow-hidden border-red-500/30 dark:border-red-500/30">
                    <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                      <span className="font-display text-sm font-semibold text-red-600 dark:text-red-400">
                        Failed Health Checks &amp; Incident History ({incidents.length})
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-60 overflow-y-auto">
                      {incidents.map((inc) => (
                        <div key={inc.id} className="p-4 text-xs space-y-1.5">
                          <div className="flex items-center justify-between gap-2 font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                            <span>{new Date(inc.checked_at).toLocaleString()}</span>
                            <span>
                              HTTP {inc.status_code ?? 'ERR'} · {inc.response_ms} ms
                            </span>
                          </div>
                          <p className="text-red-700 dark:text-red-200 font-medium">
                            {inc.incident_report || inc.error_message}
                          </p>
                          {inc.recovery_recommendation && (
                            <p className="text-slate-600 dark:text-slate-300">
                              <strong className="text-slate-900 dark:text-white">Safe Recovery:</strong>{' '}
                              {inc.recovery_recommendation}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </SurfaceCard>
                )}

                <SurfaceCard className="overflow-hidden">
                  <div className="px-5 py-3 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Probe Timeline ({history.length})
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-[#1d2940] text-xs">
                    {history
                      .slice((historyPage - 1) * HISTORY_PAGE_SIZE, historyPage * HISTORY_PAGE_SIZE)
                      .map((h) => (
                      <div key={h.id} className="px-5 py-2.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {new Date(h.checked_at).toLocaleString()}
                        </span>
                        <span className="font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                          HTTP {h.status_code ?? 'ERR'}
                        </span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {h.response_ms} ms
                        </span>
                        <WorkflowStatusLabel status={h.ok ? 'healthy' : 'failed'} />
                      </div>
                    ))}
                  </div>
                  <Pagination
                    page={historyPage}
                    pageSize={HISTORY_PAGE_SIZE}
                    totalItems={history.length}
                    onPageChange={setHistoryPage}
                  />
                </SurfaceCard>
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove health endpoint?"
        description={`Stop monitoring ${deleteTarget?.name || ''} and remove its probe history?`}
        confirmLabel="Remove Monitor"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
}
