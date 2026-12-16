import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  FileCode2,
  FlaskConical,
  FolderGit2,
  FolderPlus,
  Gauge,
  GitBranch,
  GitPullRequest,
  RefreshCw,
  Rocket,
  ShieldAlert,
} from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { MonitorHealthLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { MonitoringEndpoint, Project, RepairSuggestion } from '../types/deploymind.ts';

interface OverviewPayload {
  metrics: {
    connectedRepositories: number;
    totalProjects: number;
    sampleProjects: number;
    projectsAnalyzed: number;
    errorsDetected: number;
    issuesRepaired: number;
    pendingApprovals: number;
    verifiedRepairs: number;
    buildSuccessRate: number | null;
    deploymentHealthAvg: number | null;
    monitoredEndpoints: number;
    githubConnected: boolean;
    codeReviewOpen: number;
    criticalSecurityCount: number;
    testsGenerated: number;
    testsPassed: number;
    testsFailed: number;
    activeIncidents: number;
  };
  latestReleaseRisk: {
    id: number;
    project_id: number;
    project_name: string;
    release_ref: string;
    risk_score: number;
    risk_level: string;
  } | null;
  recentPullRequests: Array<{
    id: number;
    summary: string;
    branch_name: string;
    pr_number: number | null;
    pr_url: string | null;
    project_name: string;
  }>;
  recentTasks: Array<{
    id: number;
    project_id: number;
    project_name: string;
    task_type: string;
    status: string;
    current_stage: string;
    progress: number;
  }>;
  severityDistribution: Array<{ name: string; value: number }>;
  repairOutcomeDistribution?: Array<{ name: string; value: number }>;
  deployments: Array<{ project_id: number; project_name: string; provider: string; readiness_score: number }>;
  recentActivities: Array<{
    id: number;
    task_id: number;
    project_name: string;
    agent_name: string;
    stage: string;
    status: string;
    summary: string;
    duration_ms: number;
    created_at: string;
  }>;
  projects?: Project[];
}

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const CHART_TOOLTIP_STYLE = {
  backgroundColor: 'rgba(23, 43, 70, 0.94)',
  borderColor: 'rgba(85, 216, 229, 0.25)',
  borderRadius: '10px',
  color: '#F8FAFC',
  fontSize: '12px',
  backdropFilter: 'blur(12px)',
};

export function OverviewPage() {
  const { user } = useAuth();
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [pendingRepairs, setPendingRepairs] = useState<RepairSuggestion[]>([]);
  const [endpoints, setEndpoints] = useState<MonitoringEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOverview = async () => {
    setLoading(true);
    setError('');
    try {
      const [ovRes, repRes, monRes] = await Promise.all([
        apiClient.get<OverviewPayload>('/overview'),
        apiClient.get<{ repairs: RepairSuggestion[] }>('/repairs'),
        apiClient.get<{ endpoints: MonitoringEndpoint[] }>('/monitoring'),
      ]);
      setData(ovRes.data);
      setPendingRepairs(repRes.data.repairs.filter((r) => r.status === 'pending').slice(0, 5));
      setEndpoints(monRes.data.endpoints.slice(0, 5));
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <SkeletonGrid count={6} />
      </div>
    );
  }

  if (error) {
    return <ErrorBanner message={error} />;
  }

  const m = data!.metrics;
  const recentProjects = data!.projects || [];
  const greetingName = user?.name?.split(' ')[0] || 'Developer';
  const latestRisk = data!.latestReleaseRisk;

  const deploymentChartData = data!.deployments.map((d) => ({
    name: d.project_name.replace(/^Sample · /, '').slice(0, 18),
    readiness: d.readiness_score,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${getTimeGreeting()}, ${greetingName}.`}
        description={`Unified Autonomous Engineering Intelligence command center.${
          m.sampleProjects > 0
            ? ` Includes ${m.sampleProjects} explicitly marked sample demo repository(s).`
            : ''
        }`}
        actions={
          <>
            <button
              type="button"
              onClick={loadOverview}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/70 dark:bg-white/5 text-xs font-medium text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Refresh</span>
            </button>
            <Link
              to="/projects"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium whitespace-nowrap"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span>Add Project</span>
            </Link>
          </>
        }
      />

      {/* Row 1: Core Engineering KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-4">
        <MetricCard
          label="Connected Repos"
          value={m.connectedRepositories}
          detail={m.githubConnected ? 'GitHub linked' : 'Not connected'}
          icon={<GitBranch className="h-4 w-4" />}
          accentClass="text-[#263D65] dark:text-[#36C6C9]"
        />
        <MetricCard
          label="Projects Analyzed"
          value={`${m.projectsAnalyzed} / ${m.totalProjects}`}
          detail={m.sampleProjects > 0 ? `${m.sampleProjects} demo data` : 'Live workspaces'}
          icon={<FolderGit2 className="h-4 w-4" />}
          accentClass="text-[#9749D5] dark:text-[#55D8E5]"
        />
        <MetricCard
          label="Issues &amp; Security"
          value={m.errorsDetected}
          detail={`${m.criticalSecurityCount} critical/sec · ${m.issuesRepaired} repaired`}
          icon={<ShieldAlert className="h-4 w-4" />}
          accentClass={m.criticalSecurityCount > 0 ? 'text-[#EC4D9B]' : 'text-amber-600 dark:text-[#D9E99B]'}
        />
        <MetricCard
          label="AI Code Reviews"
          value={m.codeReviewOpen}
          detail="Open review findings"
          icon={<FileCode2 className="h-4 w-4" />}
          accentClass="text-[#263D65] dark:text-[#55D8E5]"
        />
        <MetricCard
          label="Tests &amp; Sandbox"
          value={`${m.testsPassed} passed`}
          detail={`${m.testsFailed} failed · ${m.testsGenerated} awaiting run`}
          icon={<FlaskConical className="h-4 w-4" />}
          accentClass={m.testsFailed > 0 ? 'text-[#EC4D9B]' : 'text-teal-600 dark:text-[#36C6C9]'}
        />
        <MetricCard
          label="Release Risk &amp; Ops"
          value={latestRisk ? `${latestRisk.risk_score}/100` : 'N/A'}
          detail={`${m.activeIncidents} active incident(s) · ${m.monitoredEndpoints} monitor(s)`}
          icon={m.activeIncidents > 0 ? <AlertOctagon className="h-4 w-4" /> : <Gauge className="h-4 w-4" />}
          accentClass={
            m.activeIncidents > 0 || (latestRisk && latestRisk.risk_score >= 45)
              ? 'text-amber-600 dark:text-[#D9E99B]'
              : 'text-teal-600 dark:text-[#36C6C9]'
          }
        />
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <SurfaceCard className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">
              Error Severity Distribution
            </h2>
            <Link to="/errors" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline inline-flex items-center gap-1">
              <span>Inspect</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data!.severityDistribution}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(85,216,229,0.14)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Bar dataKey="value" fill="#55D8E5" radius={[5, 5, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SurfaceCard>

        <SurfaceCard className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">
              Repair Verification Status
            </h2>
            <Link to="/repairs" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline inline-flex items-center gap-1">
              <span>Queue</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data!.repairOutcomeDistribution || []}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(85,216,229,0.14)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Bar dataKey="value" fill="#36C6C9" radius={[5, 5, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </SurfaceCard>

        <SurfaceCard className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">
              Deployment Readiness
            </h2>
            <Link to="/deployments" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline inline-flex items-center gap-1">
              <span>Adapters</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
          {deploymentChartData.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-500 dark:text-slate-300">
              Analyze a project to view deployment readiness scores.
            </div>
          ) : (
            <div className="h-52">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={deploymentChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(85,216,229,0.14)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: '#94a3b8' }} />
                  <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                  <Bar dataKey="readiness" fill="#9749D5" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </SurfaceCard>
      </div>

      {/* Operational Widgets Row: Recent Tasks & Projects, Pending Repairs & PRs, Monitoring & Release Risk */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Recent Tasks &amp; Projects
            </h2>
            <Link to="/projects" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline">
              Workspaces
            </Link>
          </div>
          {data!.recentTasks.length === 0 && recentProjects.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">No projects or tasks recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {(data!.recentTasks.length > 0 ? data!.recentTasks.slice(0, 5) : []).map((t) => (
                <Link
                  key={`task-${t.id}`}
                  to="/agent"
                  className="px-5 py-3 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-white/10/60 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {t.project_name}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      #{t.id} · {t.current_stage} ({t.progress}%)
                    </div>
                  </div>
                  <WorkflowStatusLabel status={t.status} />
                </Link>
              ))}
              {data!.recentTasks.length === 0 &&
                recentProjects.slice(0, 5).map((p) => (
                  <Link
                    key={p.id}
                    to={`/projects/${p.id}`}
                    className="px-5 py-3 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-white/10/60 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{p.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {p.source_type === 'sample' ? 'Demo Data' : p.source_type} · {p.default_branch}
                      </div>
                    </div>
                    <WorkflowStatusLabel status={p.status} />
                  </Link>
                ))}
            </div>
          )}
        </SurfaceCard>

        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Pending Repairs &amp; Pull Requests
            </h2>
            <Link to="/repairs" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline">
              Review ({m.pendingApprovals})
            </Link>
          </div>
          {pendingRepairs.length === 0 && data!.recentPullRequests.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">No pending repairs or opened pull requests yet.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {pendingRepairs.map((r) => (
                <Link
                  key={`rep-${r.id}`}
                  to={`/repairs?repairId=${r.id}`}
                  className="px-5 py-3 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-white/10/60 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{r.summary}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {r.project_name} · {r.confidence}% confidence
                    </div>
                  </div>
                  <WorkflowStatusLabel status={r.status} />
                </Link>
              ))}
              {data!.recentPullRequests.map((pr) => (
                <a
                  key={`pr-${pr.id}`}
                  href={pr.pr_url || '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="px-5 py-3 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-white/10/60 transition-colors"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <GitPullRequest className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{pr.summary}</div>
                      <div className="text-[11px] font-mono text-slate-500 truncate">
                        PR #{pr.pr_number} · {pr.project_name}
                      </div>
                    </div>
                  </div>
                  <WorkflowStatusLabel status="pr_created" />
                </a>
              ))}
            </div>
          )}
        </SurfaceCard>

        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Monitoring &amp; Release Gate
            </h2>
            <Link to="/release-risk" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline">
              Risk Gate
            </Link>
          </div>
          {latestRisk && (
            <Link
              to="/release-risk"
              className="px-5 py-3 border-b border-slate-100 dark:border-white/12 flex items-center justify-between gap-2 bg-slate-50/60 dark:bg-[#090e1a] hover:bg-slate-100 dark:hover:bg-white/10"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  Release Risk: {latestRisk.project_name}
                </div>
                <div className="text-[11px] font-mono text-slate-500 truncate">
                  Ref {latestRisk.release_ref} · {latestRisk.risk_level}
                </div>
              </div>
              <span className="font-mono text-xs font-semibold text-[#263D65] dark:text-[#55D8E5] tabular-nums">
                {latestRisk.risk_score}/100
              </span>
            </Link>
          )}
          {endpoints.length === 0 ? (
            <div className="p-5 text-xs text-slate-500">
              No public health endpoints registered yet. Add one in Monitoring.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {endpoints.map((ep) => (
                <div key={ep.id} className="px-5 py-3 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{ep.name}</div>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {ep.last_response_ms !== null ? `${ep.last_response_ms} ms` : '—'} · Uptime {ep.uptime_pct}%
                    </div>
                  </div>
                  <MonitorHealthLabel
                    statusCode={ep.last_status_code}
                    responseMs={ep.last_response_ms}
                    lastCheckedAt={ep.last_checked_at}
                  />
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      </div>

      {/* Recent Agent Executions Table */}
      <SurfaceCard className="overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-blue-500" />
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Agent Activity Timeline
            </h2>
          </div>
          <Link to="/agent" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline">
            Open Agent Control Center
          </Link>
        </div>

        {data!.recentActivities.length === 0 ? (
          <EmptyState
            title="No agent runs recorded yet"
            description="Analyze a project or connect a GitHub repository to start autonomous inspections."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Agent</th>
                  <th className="px-5 py-3 font-medium">Project</th>
                  <th className="px-5 py-3 font-medium">Stage</th>
                  <th className="px-5 py-3 font-medium">Summary</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1d2940]/80">
                {data!.recentActivities.map((act) => (
                  <tr key={act.id} className="hover:bg-slate-50 dark:hover:bg-white/10/50">
                    <td className="px-5 py-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {act.agent_name}
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {act.project_name}
                    </td>
                    <td className="px-5 py-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">{act.stage}</td>
                    <td className="px-5 py-3 text-slate-700 dark:text-slate-300 max-w-md truncate">{act.summary}</td>
                    <td className="px-5 py-3 whitespace-nowrap">
                      <WorkflowStatusLabel status={act.status} />
                    </td>
                    <td className="px-5 py-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {act.duration_ms} ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
