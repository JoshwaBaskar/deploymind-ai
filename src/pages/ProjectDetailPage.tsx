import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Bot,
  Code2,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Layers,
  Play,
  Rocket,
  Wrench,
} from 'lucide-react';
import {
  CodeViewer,
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { MonitorHealthLabel, SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  AgentExecution,
  AgentTask,
  DeploymentConfig,
  DetectedIssue,
  MonitoringEndpoint,
  Project,
  RepairSuggestion,
  VerificationResult,
} from '../types/deploymind.ts';

type ProjectTab =
  | 'overview'
  | 'source'
  | 'analysis'
  | 'issues'
  | 'repairs'
  | 'deployment'
  | 'monitoring'
  | 'activity';

const TABS: Array<{ id: ProjectTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: Layers },
  { id: 'source', label: 'Source Code', icon: Code2 },
  { id: 'analysis', label: 'Analysis', icon: FolderTree },
  { id: 'issues', label: 'Issues', icon: AlertTriangle },
  { id: 'repairs', label: 'Repairs', icon: GitPullRequest },
  { id: 'deployment', label: 'Deployment', icon: Rocket },
  { id: 'monitoring', label: 'Monitoring', icon: Activity },
  { id: 'activity', label: 'Activity', icon: Bot },
];

function safeParse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface ProjectDetailResponse {
  project: Project;
  issues: DetectedIssue[];
  repairs: RepairSuggestion[];
  deployment: DeploymentConfig | null;
  tasks: AgentTask[];
  executions?: Array<AgentExecution & { task_type?: string }>;
  endpoints?: MonitoringEndpoint[];
  verifications?: VerificationResult[];
  repoConfig?: { repo_full_name: string; repo_url: string; default_branch: string } | null;
}

export function ProjectDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { pushToast } = useToast();

  const [data, setData] = useState<ProjectDetailResponse | null>(null);
  const [activeTab, setActiveTab] = useState<ProjectTab>('overview');
  const [files, setFiles] = useState<string[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [loadingFile, setLoadingFile] = useState(false);

  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [generatingIssueId, setGeneratingIssueId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const loadDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.get<ProjectDetailResponse>(`/projects/${id}`);
      setData(res.data);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  const loadFile = useCallback(
    async (filePath?: string) => {
      if (!id) return;
      setLoadingFile(true);
      try {
        const res = await apiClient.get<{ files: string[]; activePath: string | null; content: string | null }>(
          `/projects/${id}/files`,
          { params: filePath ? { path: filePath } : undefined }
        );
        setFiles(res.data.files);
        if (res.data.activePath) {
          setSelectedFilePath(res.data.activePath);
          setFileContent(res.data.content ?? '');
        } else if (res.data.files.length > 0 && !filePath) {
          const first = res.data.files[0];
          const firstRes = await apiClient.get<{ activePath: string | null; content: string | null }>(
            `/projects/${id}/files`,
            { params: { path: first } }
          );
          setSelectedFilePath(firstRes.data.activePath || first);
          setFileContent(firstRes.data.content ?? '');
        }
      } catch (err) {
        setError(extractErrorMessage(err));
      } finally {
        setLoadingFile(false);
      }
    },
    [id]
  );

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (activeTab === 'source' && files.length === 0) {
      loadFile();
    }
  }, [activeTab, files.length, loadFile]);

  const handleAnalyze = async () => {
    setRunning(true);
    setError('');
    try {
      await apiClient.post(`/projects/${id}/analyze`);
      await loadDetail();
      pushToast({ title: 'Analysis completed', message: 'Project diagnostics and deployment checks refreshed.', variant: 'success' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleProposeRepair = async (issueId: number) => {
    setGeneratingIssueId(issueId);
    try {
      const res = await apiClient.post<{ repair: { id: number } }>(`/issues/${issueId}/repair`);
      pushToast({ title: 'Repair proposal generated', variant: 'success' });
      navigate(`/repairs?repairId=${res.data.repair.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setGeneratingIssueId(null);
    }
  };

  if (loading && !data) {
    return <SkeletonGrid count={6} />;
  }

  if (error && !data) {
    return <ErrorBanner message={error || 'Project not found'} />;
  }

  const {
    project,
    issues,
    repairs,
    deployment,
    tasks,
    executions = [],
    endpoints = [],
    verifications = [],
    repoConfig,
  } = data!;

  const languages = safeParse<string[]>(project.languages_json, []);
  const frameworks = safeParse<string[]>(project.frameworks_json, []);
  const pkgManagers = safeParse<string[]>(project.package_managers_json, []);
  const buildCmds = safeParse<string[]>(project.build_commands_json, []);
  const testCmds = safeParse<string[]>(project.test_commands_json, []);
  const deps = safeParse<Array<{ name: string; version: string; source: string; dev: boolean }>>(
    project.dependencies_json,
    []
  );
  const folderSummary = safeParse<{ totalFiles?: number; keyFiles?: string[] }>(project.folder_summary_json, {});
  const latestVerification = verifications[0];

  return (
    <div className="space-y-6">
      <div>
        <Link to="/projects" className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-blue-500 mb-2">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Projects</span>
        </Link>

        <PageHeader
          title={project.name}
          description={`${project.source_type === 'sample' ? 'Sample Demo' : project.source_type} · Branch ${
            project.default_branch
          } · ${folderSummary.totalFiles ?? 0} files scanned${
            repoConfig ? ` · ${repoConfig.repo_full_name}` : ''
          }`}
          actions={
            <button
              type="button"
              onClick={handleAnalyze}
              disabled={running}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{running ? 'Running Pipeline...' : 'Run Full Analysis'}</span>
            </button>
          }
        />
      </div>

      <ErrorBanner message={error} />

      {/* 8-Tab Navigation Strip */}
      <div className="border-b border-slate-200 dark:border-white/12 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max" role="tablist" aria-label="Project sections">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-blue-600 text-[#263D65] dark:text-[#55D8E5]'
                    : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                {tab.id === 'issues' && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">({issues.length})</span>
                )}
                {tab.id === 'repairs' && (
                  <span className="font-mono text-[11px] tabular-nums text-slate-400">({repairs.length})</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard
              label="Technology Stack"
              value={languages.join(', ') || 'Pending'}
              detail={`Frameworks: ${frameworks.join(', ') || 'None'}`}
            />
            <MetricCard
              label="Detected Issues"
              value={issues.length}
              detail={`${issues.filter((i) => i.repair_status === 'repaired').length} repaired`}
              accentClass="text-amber-500"
            />
            <MetricCard
              label="Latest Verification"
              value={latestVerification ? (latestVerification.passed ? 'Passed' : 'Failed') : 'Not run'}
              detail={latestVerification ? `${latestVerification.duration_ms} ms` : 'Approve a repair to verify'}
              accentClass="text-emerald-500"
            />
            <MetricCard
              label="Deployment Target"
              value={deployment?.provider || 'Not scanned'}
              detail={deployment ? `Readiness ${deployment.readiness_score}/100` : 'No config detected'}
              accentClass="text-violet-500"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <SurfaceCard className="p-5 space-y-3">
              <div className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Repository &amp; Build Profile
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <div className="text-slate-500">Default Branch</div>
                  <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-200">{project.default_branch}</div>
                </div>
                <div>
                  <div className="text-slate-500">Package Managers</div>
                  <div className="mt-0.5 text-slate-900 dark:text-slate-200">{pkgManagers.join(', ') || 'None'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Build Command</div>
                  <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-200">{buildCmds[0] || 'Not set'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Test Command</div>
                  <div className="mt-0.5 font-mono text-slate-900 dark:text-slate-200">{testCmds[0] || 'Auto-detected'}</div>
                </div>
              </div>
              {repoConfig?.repo_url && (
                <div className="pt-2 border-t border-slate-100 dark:border-white/12 text-xs">
                  <a
                    href={repoConfig.repo_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-blue-500 hover:underline"
                  >
                    <GitBranch className="h-3.5 w-3.5" />
                    <span>{repoConfig.repo_full_name} on GitHub</span>
                  </a>
                </div>
              )}
            </SurfaceCard>

            <SurfaceCard className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Recent Agent Execution
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('activity')}
                  className="text-xs text-blue-500 hover:underline"
                >
                  View all
                </button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#1d2940] text-xs">
                {executions.length === 0 ? (
                  <div className="p-5 text-slate-500">No execution steps recorded yet.</div>
                ) : (
                  executions.slice(0, 5).map((ex) => (
                    <div key={ex.id} className="px-5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {ex.agent_name} · {ex.stage}
                        </div>
                        <div className="text-slate-500 truncate">{ex.summary}</div>
                      </div>
                      <WorkflowStatusLabel status={ex.status} />
                    </div>
                  ))
                )}
              </div>
            </SurfaceCard>
          </div>
        </div>
      )}

      {/* TAB 2: SOURCE CODE */}
      {activeTab === 'source' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <SurfaceCard className="lg:col-span-4 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-white/12 text-xs font-semibold text-slate-900 dark:text-white">
              Workspace Files ({files.length})
            </div>
            {files.length === 0 ? (
              <div className="p-5 text-xs text-slate-500">No files available in workspace directory.</div>
            ) : (
              <div className="max-h-[460px] overflow-y-auto divide-y divide-slate-100 dark:divide-[#1d2940]">
                {files.map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => loadFile(f)}
                    className={`w-full text-left px-4 py-2 font-mono text-xs truncate transition-colors ${
                      selectedFilePath === f
                        ? 'bg-blue-600/10 text-[#263D65] dark:text-[#55D8E5] font-medium'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/10'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            )}
          </SurfaceCard>

          <SurfaceCard className="lg:col-span-8 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-white/12 flex items-center justify-between text-xs">
              <span className="font-mono font-semibold text-slate-900 dark:text-white truncate">
                {selectedFilePath || 'Select a file'}
              </span>
              <span className="text-slate-500">Secrets automatically redacted</span>
            </div>
            {loadingFile ? (
              <div className="p-8 text-xs text-slate-500">Loading source file...</div>
            ) : !selectedFilePath ? (
              <div className="p-8 text-xs text-slate-500">Select a file on the left to inspect source code.</div>
            ) : (
              <CodeViewer code={fileContent} filePath={selectedFilePath} />
            )}
          </SurfaceCard>
        </div>
      )}

      {/* TAB 3: ANALYSIS (Stack, Architecture & Dependencies) */}
      {activeTab === 'analysis' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SurfaceCard className="p-5 space-y-4 text-xs">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Detected Architecture &amp; Key Files
            </h2>
            <div className="space-y-2">
              <div className="text-slate-500">Languages: {languages.join(', ') || 'None'}</div>
              <div className="text-slate-500">Frameworks: {frameworks.join(', ') || 'None'}</div>
              <div className="text-slate-500">Package Managers: {pkgManagers.join(', ') || 'None'}</div>
            </div>
            <div className="pt-2 border-t border-slate-100 dark:border-white/12">
              <div className="font-semibold text-slate-700 dark:text-slate-300 mb-2">Key Entry &amp; Config Files</div>
              <div className="flex flex-wrap gap-2 font-mono">
                {(folderSummary.keyFiles || []).map((kf) => (
                  <span key={kf} className="px-2 py-1 rounded border border-slate-200 dark:border-white/12">
                    {kf}
                  </span>
                ))}
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard className="overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold">
              Dependencies ({deps.length})
            </div>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1d2940] text-xs">
              {deps.length === 0 ? (
                <div className="p-5 text-slate-500">No dependency manifests detected.</div>
              ) : (
                deps.map((d, i) => (
                  <div key={`${d.name}-${i}`} className="px-5 py-2.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-slate-800 dark:text-slate-200">{d.name}</span>
                    <span className="font-mono text-slate-500">
                      {d.version} · {d.source}
                    </span>
                  </div>
                ))
              )}
            </div>
          </SurfaceCard>
        </div>
      )}

      {/* TAB 4: ISSUES */}
      {activeTab === 'issues' && (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Detected Issues ({issues.length})
            </h2>
            <Link to={`/errors?projectId=${project.id}`} className="text-xs text-blue-500 hover:underline">
              Open in Error Intelligence
            </Link>
          </div>
          {issues.length === 0 ? (
            <EmptyState
              title="No issues detected"
              description="Run analysis after updating code to verify syntax, security, and dependency rules."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {issues.map((issue) => (
                <div key={issue.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <SeverityLabel severity={issue.severity} />
                      <span className="text-sm font-medium text-slate-900 dark:text-white truncate">{issue.title}</span>
                    </div>
                    <div className="mt-1 text-xs font-mono text-slate-500 truncate">
                      {issue.file_path || 'Config'}
                      {issue.line_number ? `:${issue.line_number}` : ''} · {issue.category}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <WorkflowStatusLabel status={issue.repair_status} />
                    <button
                      type="button"
                      onClick={() => handleProposeRepair(issue.id)}
                      disabled={generatingIssueId === issue.id}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg dm-btn-primary text-xs font-medium"
                    >
                      <Wrench className="h-3 w-3" />
                      <span>{generatingIssueId === issue.id ? 'Generating...' : 'Propose Repair'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      )}

      {/* TAB 5: REPAIRS */}
      {activeTab === 'repairs' && (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Repair Suggestions &amp; Verification ({repairs.length})
            </h2>
            <Link to="/repairs" className="text-xs text-blue-500 hover:underline">
              Open Code Repairs
            </Link>
          </div>
          {repairs.length === 0 ? (
            <EmptyState
              title="No repair proposals generated yet"
              description="Propose a repair from the Issues tab to review code diffs and run isolated tests."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {repairs.map((r) => (
                <div key={r.id} className="px-5 py-4 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <Link
                      to={`/repairs?repairId=${r.id}`}
                      className="font-semibold text-slate-900 dark:text-white hover:text-blue-500 truncate block"
                    >
                      {r.summary}
                    </Link>
                    <div className="mt-0.5 font-mono text-slate-500 truncate">
                      {r.branch_name} · {r.confidence}% confidence
                    </div>
                  </div>
                  <WorkflowStatusLabel status={r.status} />
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      )}

      {/* TAB 6: DEPLOYMENT */}
      {activeTab === 'deployment' && (
        <SurfaceCard className="p-5 space-y-4 text-xs">
          {!deployment ? (
            <EmptyState
              title="Deployment configuration not analyzed"
              description="Run project analysis to detect Vercel, Render, Docker, Kubernetes, or cloud deployment configs."
            />
          ) : (
            <>
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    Detected Provider: {deployment.provider}
                  </div>
                  <div className="text-slate-500 mt-0.5">
                    Static configuration detection (readiness {deployment.readiness_score}/100)
                  </div>
                </div>
                <Link to="/deployments" className="text-blue-500 hover:underline">
                  Full Adapter View
                </Link>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                  <div className="text-slate-500">Build Command</div>
                  <div className="mt-1 font-mono">{deployment.build_command || 'Not detected'}</div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                  <div className="text-slate-500">Runtime</div>
                  <div className="mt-1">{deployment.runtime_info}</div>
                </div>
              </div>
            </>
          )}
        </SurfaceCard>
      )}

      {/* TAB 7: MONITORING */}
      {activeTab === 'monitoring' && (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Health Endpoints ({endpoints.length})
            </h2>
            <Link to="/monitoring" className="text-xs text-blue-500 hover:underline">
              Manage Monitors
            </Link>
          </div>
          {endpoints.length === 0 ? (
            <EmptyState
              title="No health endpoints linked"
              description="Register public HTTP/HTTPS health URLs in Production Monitoring to track availability and response latency."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {endpoints.map((ep) => (
                <div key={ep.id} className="px-5 py-3.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">{ep.name}</div>
                    <div className="font-mono text-slate-500 truncate">{ep.url}</div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 tabular-nums">
                    <span className="font-mono text-slate-500">{ep.last_response_ms ?? '—'} ms</span>
                    <MonitorHealthLabel
                      statusCode={ep.last_status_code}
                      responseMs={ep.last_response_ms}
                      lastCheckedAt={ep.last_checked_at}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      )}

      {/* TAB 8: ACTIVITY */}
      {activeTab === 'activity' && (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold">
            Agent Execution History ({tasks.length} tasks · {executions.length} steps)
          </div>
          <div className="divide-y divide-slate-100 dark:divide-[#1d2940] text-xs">
            {executions.length === 0 ? (
              <div className="p-6 text-slate-500">No agent execution records found for this project.</div>
            ) : (
              executions.map((ex) => (
                <div key={ex.id} className="px-5 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {ex.agent_name} · {ex.stage}
                    </div>
                    <div className="text-slate-500 truncate">{ex.summary}</div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="font-mono text-slate-500 tabular-nums">{ex.duration_ms} ms</span>
                    <WorkflowStatusLabel status={ex.status} />
                  </div>
                </div>
              ))
            )}
          </div>
        </SurfaceCard>
      )}
    </div>
  );
}
