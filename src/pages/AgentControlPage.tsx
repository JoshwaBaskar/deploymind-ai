import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  GitPullRequest,
  Play,
  RotateCcw,
  ShieldCheck,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  AgentDescriptor,
  AgentExecution,
  AgentTask,
  DetectedIssue,
  Project,
  RepairSuggestion,
  VerificationResult,
} from '../types/deploymind.ts';

const TIMELINE_STAGES = [
  { key: 'Repository Connected', label: 'Repository Connected' },
  { key: 'Project Analyzed', label: 'Analyzing Project' },
  { key: 'Errors Detected', label: 'Detecting Errors' },
  { key: 'Root Cause Identified', label: 'Investigating Root Cause' },
  { key: 'Repair Generated', label: 'Generating Repair' },
  { key: 'Tests Executed', label: 'Running Tests' },
  { key: 'Verification Completed', label: 'Verifying Changes' },
  { key: 'Pull Request Created', label: 'Preparing Pull Request' },
];

function formatDetailsJson(raw: string): string {
  if (!raw || raw.trim() === '{}' || raw.trim() === '') return '';
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && Object.keys(parsed).length === 0) return '';
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function AgentControlPage() {
  const { token } = useAuth();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [selectedTask, setSelectedTask] = useState<AgentTask | null>(null);
  const [executions, setExecutions] = useState<AgentExecution[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | ''>('');
  const [projectIssues, setProjectIssues] = useState<DetectedIssue[]>([]);
  const [projectRepairs, setProjectRepairs] = useState<RepairSuggestion[]>([]);
  const [projectVerifications, setProjectVerifications] = useState<VerificationResult[]>([]);
  const [expandedExecIds, setExpandedExecIds] = useState<Record<number, boolean>>({});
  const [expandedVerifyIds, setExpandedVerifyIds] = useState<Record<number, boolean>>({});
  const [wsConnected, setWsConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<Array<{ timestamp: string; summary: string; stage: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [rejectRepairTarget, setRejectRepairTarget] = useState<RepairSuggestion | null>(null);
  const [agentRegistry, setAgentRegistry] = useState<AgentDescriptor[]>([]);
  const [showRegistry, setShowRegistry] = useState(false);
  const [error, setError] = useState('');

  const loadProjectContext = useCallback(async (projectId: number) => {
    try {
      const res = await apiClient.get<{
        issues: DetectedIssue[];
        repairs: RepairSuggestion[];
        verifications?: VerificationResult[];
      }>(`/projects/${projectId}`);
      setProjectIssues(res.data.issues);
      setProjectRepairs(res.data.repairs);
      setProjectVerifications(res.data.verifications || []);
    } catch {
      // ignore non-critical context fetch
    }
  }, []);

  const selectTask = useCallback(
    async (taskId: number) => {
      try {
        const res = await apiClient.get<{ task: AgentTask; executions: AgentExecution[] }>(
          `/agent/tasks/${taskId}`
        );
        setSelectedTask(res.data.task);
        setExecutions(res.data.executions);
        await loadProjectContext(res.data.task.project_id);
      } catch (err) {
        setError(extractErrorMessage(err));
      }
    },
    [loadProjectContext]
  );

  const loadTasks = useCallback(
    async (preferredTaskId?: number) => {
      try {
        const [tasksRes, projRes, regRes] = await Promise.all([
          apiClient.get<{ tasks: AgentTask[] }>('/agent/tasks'),
          apiClient.get<{ projects: Project[] }>('/projects'),
          apiClient.get<{ agents: AgentDescriptor[] }>('/agents/registry'),
        ]);
        setTasks(tasksRes.data.tasks);
        setProjects(projRes.data.projects);
        setAgentRegistry(regRes.data.agents || []);
        if (projRes.data.projects.length > 0) {
          setSelectedProjectId((prev) => prev || projRes.data.projects[0].id);
        }
        const targetId = preferredTaskId || tasksRes.data.tasks[0]?.id;
        if (targetId) {
          await selectTask(targetId);
        }
      } catch (err) {
        setError(extractErrorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [selectTask]
  );

  useEffect(() => {
    loadTasks();
  }, [loadTasks]);

  const selectedTaskIdRef = useRef<number | undefined>(undefined);
  selectedTaskIdRef.current = selectedTask?.id;

  useEffect(() => {
    if (!token) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/agent?token=${encodeURIComponent(token)}`);
    let reloadTimer: number | null = null;
    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.event === 'agent_execution' || msg.event === 'task_progress') {
          setLiveEvents((prev) => [
            {
              timestamp: msg.timestamp || new Date().toISOString(),
              stage: msg.stage || 'Update',
              summary: msg.summary || `Stage ${msg.stage} (${msg.progress ?? 0}%)`,
            },
            ...prev.slice(0, 14),
          ]);
          if (reloadTimer !== null) window.clearTimeout(reloadTimer);
          reloadTimer = window.setTimeout(() => {
            loadTasks(selectedTaskIdRef.current);
          }, 400);
        }
      } catch {
        // ignore malformed frame
      }
    };
    return () => {
      if (reloadTimer !== null) window.clearTimeout(reloadTimer);
      ws.close();
    };
  }, [loadTasks, token]);

  const runPipelineForProject = async (projectId: number) => {
    setRunning(true);
    setError('');
    try {
      const res = await apiClient.post<{ taskId: number }>(`/projects/${projectId}/analyze`);
      await loadTasks(res.data.taskId);
      pushToast({
        title: 'Agent pipeline completed',
        message: `Task #${res.data.taskId} finished.`,
        variant: 'success',
      });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleProposeRepair = async (issue: DetectedIssue) => {
    setBusyAction(`issue-${issue.id}`);
    setError('');
    try {
      const res = await apiClient.post<{ repair: { id: number } }>(`/issues/${issue.id}/repair`);
      pushToast({
        title: 'Repair proposal staged',
        message: `Generated patch for "${issue.title}"`,
        variant: 'success',
      });
      if (selectedTask) {
        await loadProjectContext(selectedTask.project_id);
      }
      navigate(`/repairs?repairId=${res.data.repair.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveRepair = async (repair: RepairSuggestion) => {
    setBusyAction(`approve-${repair.id}`);
    setError('');
    try {
      const res = await apiClient.post<{ branchName: string; allPassed: boolean }>(`/repairs/${repair.id}/approve`);
      pushToast({
        title: res.data.allPassed ? 'Repair Verified' : 'Verification Failed',
        message: res.data.allPassed
          ? `Patch verified on isolated branch ${res.data.branchName}.`
          : 'Verification checks failed; workspace changes were safely rolled back.',
        variant: res.data.allPassed ? 'success' : 'error',
      });
      if (selectedTask) {
        await loadProjectContext(selectedTask.project_id);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectRepairTarget) return;
    const repair = rejectRepairTarget;
    setRejectRepairTarget(null);
    setBusyAction(`reject-${repair.id}`);
    setError('');
    try {
      await apiClient.post(`/repairs/${repair.id}/reject`);
      pushToast({ title: 'Repair proposal rejected', variant: 'info' });
      if (selectedTask) {
        await loadProjectContext(selectedTask.project_id);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusyAction(null);
    }
  };

  const currentIdx = selectedTask
    ? TIMELINE_STAGES.findIndex((s) => s.key === selectedTask.current_stage)
    : -1;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Agent Control Center"
        description="Orchestrate autonomous repository diagnostics, inspect root-cause reasoning, review execution logs, and approve staged repairs."
        actions={
          <>
            <button
              type="button"
              onClick={() => setShowRegistry((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3.5 h-9 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/75 dark:bg-white/5 text-xs font-medium text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10 whitespace-nowrap"
            >
              <Bot className="h-3.5 w-3.5 text-[#36C6C9]" />
              <span>{showRegistry ? 'Hide 14-Agent Registry' : `14-Agent Registry (${agentRegistry.length})`}</span>
            </button>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(Number(e.target.value))}
              aria-label="Select project to analyze"
              className="h-9 px-3 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/80 dark:bg-[#172B46]/70 text-xs text-[#172B46] dark:text-[#F8FAFC]"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => selectedProjectId && runPipelineForProject(Number(selectedProjectId))}
              disabled={running || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{running ? 'Running Pipeline...' : 'Run Agent Pipeline'}</span>
            </button>
          </>
        }
      />

      {showRegistry && (
        <SurfaceCard className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">
              Registered Autonomous Agents ({agentRegistry.length})
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-300/80">
              Strict permissions &amp; execution boundaries enforced by Central Orchestrator
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {agentRegistry.map((ag) => (
              <div
                key={ag.id}
                className="p-3.5 rounded-xl border border-[#263D65]/12 dark:border-white/12 bg-white/70 dark:bg-[#172B46]/55 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#172B46] dark:text-[#F8FAFC] truncate">{ag.name}</span>
                  <span className="font-mono text-[11px] text-[#263D65] dark:text-[#55D8E5] shrink-0">{ag.phase}</span>
                </div>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{ag.responsibility}</p>
                <div className="pt-1 text-[11px] text-slate-500 dark:text-slate-300/75">
                  <div>
                    <strong>Permissions:</strong> <span className="font-mono">{ag.permissions.join(', ')}</span>
                  </div>
                  <div className="mt-0.5">
                    <strong>Boundary:</strong> {ag.executionBoundary}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SurfaceCard>
      )}

      <ErrorBanner message={error} />

      {/* Agent Identity, Active Task & Progress Header */}
      <SurfaceCard className="p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-[#36C6C9] via-[#263D65] to-[#9749D5] flex items-center justify-center text-white shrink-0 shadow-[0_6px_18px_rgba(54,198,201,0.3)]">
              <Bot className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-display text-sm font-semibold text-[#172B46] dark:text-[#F8FAFC]">
                  DeployMind Autonomous Orchestrator
                </span>
                <WorkflowStatusLabel status={selectedTask?.status || (wsConnected ? 'active' : 'pending')} />
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-300/80 truncate">
                {selectedTask
                  ? `Task #${selectedTask.id} · ${selectedTask.project_name || `Project ${selectedTask.project_id}`} · Stage: ${selectedTask.current_stage}`
                  : 'Select or run a pipeline task to view live execution'}
                {' · '}
                {wsConnected ? 'WebSocket connected' : 'Connecting telemetry stream...'}
              </div>
            </div>
          </div>

          {selectedTask && (
            <div className="flex items-center gap-4 shrink-0">
              <button
                type="button"
                onClick={() => runPipelineForProject(selectedTask.project_id)}
                disabled={running}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/70 dark:bg-white/5 text-xs font-medium text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10 disabled:opacity-50 whitespace-nowrap"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{running ? 'Retrying...' : 'Retry Pipeline'}</span>
              </button>
              <div className="text-right tabular-nums">
                <div className="text-[11px] text-slate-500 dark:text-slate-300/75">Progress</div>
                <div className="font-mono text-lg font-semibold text-[#263D65] dark:text-[#55D8E5]">
                  {selectedTask.progress}%
                </div>
              </div>
            </div>
          )}
        </div>

        {selectedTask?.error_message && (
          <div
            role="alert"
            className="p-3.5 rounded-lg border border-[#EC4D9B]/45 bg-rose-50 dark:bg-[#EC4D9B]/15 text-xs text-rose-800 dark:text-rose-100 flex items-start justify-between gap-3"
          >
            <div>
              <div className="font-semibold">Task Execution Error</div>
              <div className="mt-0.5 font-mono text-[11px] whitespace-pre-wrap">{selectedTask.error_message}</div>
            </div>
            <button
              type="button"
              onClick={() => runPipelineForProject(selectedTask.project_id)}
              disabled={running}
              className="px-3 py-1.5 rounded-md bg-[#EC4D9B] hover:brightness-110 text-white text-xs font-medium shrink-0 whitespace-nowrap"
            >
              Retry Now
            </button>
          </div>
        )}

        {/* Animated Progress Bar */}
        <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-white/10 overflow-hidden">
          <div
            className={`h-full transition-all duration-300 ${
              selectedTask?.status === 'failed'
                ? 'bg-[#EC4D9B]'
                : 'bg-gradient-to-r from-[#36C6C9] via-[#55D8E5] to-[#9749D5]'
            }`}
            style={{ width: `${selectedTask?.progress ?? 0}%` }}
          />
        </div>

        {/* 8-Stage Lifecycle Timeline */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
          {TIMELINE_STAGES.map((stage, idx) => {
            const reached = idx <= currentIdx && currentIdx !== -1;
            const isCurrent = idx === currentIdx;
            const failedHere = isCurrent && selectedTask?.status === 'failed';
            return (
              <div
                key={stage.key}
                className={`p-3 rounded-lg border text-xs transition-colors ${
                  failedHere
                    ? 'border-red-500/60 bg-red-500/10 text-red-600 dark:text-red-300'
                    : isCurrent
                    ? 'border-blue-500/60 bg-blue-500/10 text-blue-600 dark:text-blue-300'
                    : reached
                    ? 'border-emerald-500/40 bg-emerald-500/5 text-slate-800 dark:text-slate-200'
                    : 'border-slate-200 dark:border-white/12 text-slate-400'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-mono text-[11px] tabular-nums">0{idx + 1}</span>
                  {reached ? (
                    failedHere ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-red-500" />
                    ) : isCurrent && selectedTask?.status === 'running' ? (
                      <Clock className="h-3.5 w-3.5 text-blue-500" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    )
                  ) : (
                    <Circle className="h-3.5 w-3.5 text-slate-500/40" />
                  )}
                </div>
                <div className="font-medium leading-snug">{stage.label}</div>
              </div>
            );
          })}
        </div>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : (
        <>
          {/* Execution History + Live Activity Timeline & Structured Logs */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <SurfaceCard className="lg:col-span-4 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Execution Tasks ({tasks.length})
              </div>
              {tasks.length === 0 ? (
                <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  No agent tasks executed yet. Run the pipeline above to start.
                </div>
              ) : (
                <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1d2940]">
                  {tasks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => selectTask(t.id)}
                      className={`w-full text-left px-5 py-3 flex items-center justify-between gap-2 transition-colors ${
                        selectedTask?.id === t.id
                          ? 'bg-blue-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-white/5'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          #{t.id} · {t.project_name || `Project ${t.project_id}`}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {t.task_type} · {t.current_stage}
                        </div>
                      </div>
                      <WorkflowStatusLabel status={t.status} />
                    </button>
                  ))}
                </div>
              )}
            </SurfaceCard>

            <SurfaceCard className="lg:col-span-8 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Agent Activity &amp; Execution Logs {selectedTask ? `(Task #${selectedTask.id})` : ''}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {executions.length} step(s)
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-96 overflow-y-auto">
                {executions.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                    Select a task to inspect per-agent execution steps and structured logs.
                  </div>
                ) : (
                  executions.map((ex) => {
                    const formattedDetails = formatDetailsJson(ex.details_json);
                    const isOpen = Boolean(expandedExecIds[ex.id]);
                    return (
                      <div key={ex.id} className="px-5 py-3.5 space-y-2">
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                              <span>{ex.agent_name}</span>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-500 dark:text-slate-400 font-normal">{ex.stage}</span>
                            </div>
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{ex.summary}</p>
                            {formattedDetails && (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedExecIds((prev) => ({ ...prev, [ex.id]: !prev[ex.id] }))
                                }
                                aria-expanded={isOpen}
                                className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-[#263D65] dark:text-[#55D8E5] hover:underline"
                              >
                                {isOpen ? (
                                  <ChevronDown className="h-3 w-3" />
                                ) : (
                                  <ChevronRight className="h-3 w-3" />
                                )}
                                <span>{isOpen ? 'Hide Step Logs' : 'View Step Logs'}</span>
                              </button>
                            )}
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            <WorkflowStatusLabel status={ex.status} />
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                              {ex.duration_ms} ms
                            </div>
                          </div>
                        </div>

                        {isOpen && formattedDetails && (
                          <pre className="p-3 rounded-lg bg-[#0f1d33] border border-white/12 text-slate-300 font-mono text-[11px] overflow-x-auto max-h-48">
                            {formattedDetails}
                          </pre>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              {liveEvents.length > 0 && (
                <div className="p-4 border-t border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70">
                  <div className="text-xs font-semibold text-slate-500 mb-2">Live WebSocket Stream</div>
                  <div className="space-y-1 max-h-32 overflow-y-auto font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {liveEvents.map((ev, i) => (
                      <div key={i}>
                        [{ev.stage}] {ev.summary}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </SurfaceCard>
          </div>

          {/* Diagnostic Context: Detected Issues + Root Cause, Repair Proposals + Approval Controls, Verification Logs */}
          {selectedTask && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <SurfaceCard className="overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                    <AlertTriangle className="h-4 w-4 text-amber-500" />
                    <span>Issues &amp; Root Cause ({projectIssues.length})</span>
                  </div>
                  <Link
                    to={`/errors?projectId=${selectedTask.project_id}`}
                    className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline"
                  >
                    All
                  </Link>
                </div>
                {projectIssues.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                    No issues detected for this project.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-96 overflow-y-auto text-xs">
                    {projectIssues.slice(0, 6).map((iss) => (
                      <div key={iss.id} className="px-5 py-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900 dark:text-white truncate">{iss.title}</span>
                          <SeverityLabel severity={iss.severity} />
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                          {iss.root_cause || iss.ai_explanation}
                        </p>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="font-mono text-[11px] text-slate-500 truncate">
                            {iss.file_path || 'Config'}
                            {iss.line_number ? `:${iss.line_number}` : ''}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleProposeRepair(iss)}
                            disabled={busyAction === `issue-${iss.id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md dm-btn-primary disabled:opacity-50 text-[11px] font-medium whitespace-nowrap"
                          >
                            <Wrench className="h-3 w-3" />
                            <span>
                              {busyAction === `issue-${iss.id}` ? 'Staging...' : 'Propose Repair'}
                            </span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </SurfaceCard>

              <SurfaceCard className="overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                    <GitPullRequest className="h-4 w-4 text-blue-500" />
                    <span>Repair Proposals ({projectRepairs.length})</span>
                  </div>
                  <Link to="/repairs" className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline">
                    Workspace
                  </Link>
                </div>
                {projectRepairs.length === 0 ? (
                  <EmptyState
                    title="No repair proposals yet"
                    description="Use Propose Repair on an issue to generate an isolated branch diff."
                  />
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-96 overflow-y-auto text-xs">
                    {projectRepairs.slice(0, 6).map((rep) => (
                      <div key={rep.id} className="px-5 py-3.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            to={`/repairs?repairId=${rep.id}`}
                            className="font-semibold text-slate-900 dark:text-white hover:text-blue-500 truncate"
                          >
                            {rep.summary}
                          </Link>
                          <WorkflowStatusLabel status={rep.status} />
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {rep.branch_name} · {rep.confidence}% confidence
                        </div>
                        {rep.status === 'pending' && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => handleApproveRepair(rep)}
                              disabled={busyAction !== null}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-medium whitespace-nowrap"
                            >
                              <Check className="h-3 w-3" />
                              <span>
                                {busyAction === `approve-${rep.id}` ? 'Verifying...' : 'Approve & Verify'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectRepairTarget(rep)}
                              disabled={busyAction !== null}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 text-[11px] font-medium whitespace-nowrap"
                            >
                              <X className="h-3 w-3" />
                              <span>Reject</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </SurfaceCard>

              <SurfaceCard className="overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                  <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                    <ShieldCheck className="h-4 w-4 text-emerald-500" />
                    <span>Verification Results ({projectVerifications.length})</span>
                  </div>
                </div>
                {projectVerifications.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                    No verification runs executed for this project yet. Approve a repair proposal to run allowlisted tests.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-96 overflow-y-auto text-xs">
                    {projectVerifications.slice(0, 6).map((v) => {
                      const hasLogs = Boolean(v.stdout_redacted || v.stderr_redacted);
                      const isLogOpen = Boolean(expandedVerifyIds[v.id]);
                      return (
                        <div key={v.id} className="px-5 py-3.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                                $ {v.command}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                Issues {v.issues_before} → {v.issues_after} · {v.duration_ms} ms
                              </div>
                            </div>
                            <WorkflowStatusLabel status={v.passed ? 'passed' : 'failed'} />
                          </div>
                          {hasLogs && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedVerifyIds((prev) => ({ ...prev, [v.id]: !prev[v.id] }))
                                }
                                aria-expanded={isLogOpen}
                                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#263D65] dark:text-[#55D8E5] hover:underline"
                              >
                                <TerminalSquare className="h-3 w-3" />
                                <span>{isLogOpen ? 'Hide Output' : 'Inspect Output'}</span>
                              </button>
                              {isLogOpen && (
                                <pre className="p-2.5 rounded-lg bg-[#0f1d33] border border-white/12 text-slate-300 font-mono text-[11px] overflow-x-auto max-h-36">
                                  {v.stdout_redacted || v.stderr_redacted}
                                </pre>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </SurfaceCard>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={Boolean(rejectRepairTarget)}
        title="Reject this repair proposal?"
        description="This marks the staged patch as rejected without applying changes to any branch."
        confirmLabel="Reject Repair"
        destructive
        onCancel={() => setRejectRepairTarget(null)}
        onConfirm={handleConfirmReject}
      />
    </div>
  );
}
