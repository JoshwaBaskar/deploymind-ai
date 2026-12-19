import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Bot,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Play,
} from 'lucide-react';
import { ErrorBanner, SkeletonGrid, SurfaceCard } from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  AgentTask,
  GitHubBranchInfo,
  GitHubCommitInfo,
  GitHubRepositoryRecord,
  GitHubWorkflowRunInfo,
  RepairSuggestion,
} from '../types/deploymind.ts';

interface RepositoryDetailPayload {
  repository: GitHubRepositoryRecord;
  branches: GitHubBranchInfo[];
  commits: GitHubCommitInfo[];
  workflowRuns: GitHubWorkflowRunInfo[];
  tasks: AgentTask[];
  repairs: RepairSuggestion[];
}

export function RepositoryDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [data, setData] = useState<RepositoryDetailPayload | null>(null);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState('');

  const loadRepo = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient.get<RepositoryDetailPayload>(`/github/repositories/${id}/branches`);
      setData(res.data);
      setSelectedBranch((prev) => prev || res.data.repository.default_branch || res.data.branches[0]?.name || 'main');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setSelectedBranch('');
    setData(null);
    loadRepo();
  }, [id, loadRepo]);

  const handleAnalyzeBranch = async () => {
    if (!id) return;
    setAnalyzing(true);
    setError('');
    try {
      const res = await apiClient.post<{ project: { id: number }; importedFiles: number }>(
        `/github/repositories/${id}/analyze`,
        { branch: selectedBranch }
      );
      pushToast({
        title: `Branch "${selectedBranch}" Analyzed`,
        message: `Imported and scanned ${res.data.importedFiles} files.`,
        variant: 'success',
      });
      await loadRepo();
      navigate(`/projects/${res.data.project.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzing(false);
    }
  };

  if (loading && !data) {
    return <SkeletonGrid count={4} />;
  }

  if (error && !data) {
    return (
      <div className="space-y-4">
        <Link to="/repositories" className="inline-flex items-center gap-1.5 text-xs text-blue-500 hover:underline">
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Repositories</span>
        </Link>
        <ErrorBanner message={error} />
      </div>
    );
  }

  const repo = data!.repository;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <Link
            to="/repositories"
            className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-blue-500 mb-2"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Repositories</span>
          </Link>
          <div className="flex items-center gap-3">
            <h1 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">{repo.full_name}</h1>
            <a
              href={repo.html_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline"
            >
              <span>GitHub</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {repo.private ? 'Private repository' : 'Public repository'} · {repo.language || 'Mixed'} · Default branch:{' '}
            <code className="font-mono">{repo.default_branch}</code>
            {repo.linked_project_id && (
              <>
                {' '}
                ·{' '}
                <Link to={`/projects/${repo.linked_project_id}`} className="text-[#263D65] dark:text-[#55D8E5] underline">
                  View Linked Project Analysis
                </Link>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-slate-400" />
            <select
              value={selectedBranch}
              onChange={(e) => setSelectedBranch(e.target.value)}
              aria-label="Select branch"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs font-mono text-slate-900 dark:text-slate-100"
            >
              {data!.branches.length > 0 ? (
                data!.branches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.name}
                  </option>
                ))
              ) : (
                <option value={repo.default_branch}>{repo.default_branch}</option>
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={handleAnalyzeBranch}
            disabled={analyzing}
            className="inline-flex items-center gap-2 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{analyzing ? 'Cloning & Analyzing...' : 'Analyze Selected Branch'}</span>
          </button>
        </div>
      </div>

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
            <GitCommitHorizontal className="h-4 w-4 text-slate-400" />
            <span>Recent Commits ({data!.commits.length})</span>
          </div>
          {data!.commits.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              No recent commits returned for this repository.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-80 overflow-y-auto">
              {data!.commits.map((c) => (
                <div key={c.sha} className="px-5 py-3 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                      {c.commit.message.split('\n')[0]}
                    </div>
                    <div className="mt-0.5 text-slate-500 dark:text-slate-400">
                      {c.commit.author.name} · {new Date(c.commit.author.date).toLocaleString()}
                    </div>
                  </div>
                  <a
                    href={c.html_url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-[#263D65] dark:text-[#55D8E5] hover:underline shrink-0"
                  >
                    {c.sha.slice(0, 7)}
                  </a>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>

        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
            <Activity className="h-4 w-4 text-slate-400" />
            <span>GitHub Actions Workflow Runs ({data!.workflowRuns.length})</span>
          </div>
          {data!.workflowRuns.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              No GitHub Actions workflow runs recorded for this repository.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-80 overflow-y-auto">
              {data!.workflowRuns.map((run) => (
                <div key={run.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{run.name}</div>
                    <div className="mt-0.5 font-mono text-slate-500 dark:text-slate-400">
                      {run.head_branch} · {run.head_sha.slice(0, 7)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <WorkflowStatusLabel status={run.conclusion || run.status} />
                    <a href={run.html_url} target="_blank" rel="noreferrer" className="text-blue-500">
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
            <Bot className="h-4 w-4 text-slate-400" />
            <span>Agent Analysis History ({data!.tasks.length})</span>
          </div>
          {data!.tasks.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              No analysis runs yet. Select a branch and click &ldquo;Analyze Selected Branch&rdquo; above.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {data!.tasks.map((t) => (
                <div key={t.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {t.task_type} · {t.current_stage}
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 tabular-nums">{t.started_at}</div>
                  </div>
                  <WorkflowStatusLabel status={t.status} />
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>

        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
            <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
              <GitPullRequest className="h-4 w-4 text-slate-400" />
              <span>Pull Requests &amp; Repairs ({data!.repairs.length})</span>
            </div>
            <Link to="/repairs" className="text-xs text-blue-500 hover:underline">
              Open Repair Queue
            </Link>
          </div>
          {data!.repairs.length === 0 ? (
            <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
              No repair proposals or pull requests generated for this repository yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {data!.repairs.map((r) => (
                <div key={r.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <Link
                      to={`/repairs?repairId=${r.id}`}
                      className="font-medium text-slate-900 dark:text-slate-100 hover:text-blue-500 truncate block"
                    >
                      {r.summary}
                    </Link>
                    <div className="font-mono text-slate-500 dark:text-slate-400 truncate">{r.branch_name}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <WorkflowStatusLabel status={r.status} />
                    {r.pr_url && (
                      <a
                        href={r.pr_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#263D65] dark:text-[#55D8E5] font-medium hover:underline"
                      >
                        PR #{r.pr_number}
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      </div>
    </div>
  );
}
