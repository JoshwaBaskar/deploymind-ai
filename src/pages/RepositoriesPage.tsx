import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ExternalLink,
  FolderGit2,
  GitBranch,
  Link2,
  Play,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  GitHubConfigStatus,
  GitHubConnectionSummary,
  GitHubRepositoryRecord,
} from '../types/deploymind.ts';

export function RepositoriesPage({ pipelinesFocus = false }: { pipelinesFocus?: boolean }) {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [connected, setConnected] = useState(false);
  const [connection, setConnection] = useState<GitHubConnectionSummary | null>(null);
  const [configStatus, setConfigStatus] = useState<GitHubConfigStatus | null>(null);
  const [repositories, setRepositories] = useState<GitHubRepositoryRecord[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'private' | 'public'>('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const loadRepositories = useCallback(
    async (sync = false) => {
      if (sync) {
        setSyncing(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const [connRes, repoRes] = await Promise.all([
          apiClient.get<{
            connected: boolean;
            connection: GitHubConnectionSummary | null;
            configStatus: GitHubConfigStatus;
          }>('/github/connections'),
          apiClient.get<{ repositories: GitHubRepositoryRecord[] }>('/github/repositories', {
            params: sync ? { sync: 'true' } : undefined,
          }),
        ]);
        setConnected(connRes.data.connected);
        setConnection(connRes.data.connection);
        setConfigStatus(connRes.data.configStatus);
        setRepositories(repoRes.data.repositories);
        if (sync) {
          pushToast({
            title: 'Repositories Synchronized',
            message: `${repoRes.data.repositories.length} authorized repository(s) loaded.`,
            variant: 'success',
          });
        }
      } catch (err) {
        setError(extractErrorMessage(err));
      } finally {
        setLoading(false);
        setSyncing(false);
      }
    },
    [pushToast]
  );

  useEffect(() => {
    loadRepositories(false);
  }, [loadRepositories]);

  const handleAnalyzeRepo = async (repo: GitHubRepositoryRecord) => {
    setAnalyzingId(repo.id);
    setError('');
    try {
      const res = await apiClient.post<{ project: { id: number }; importedFiles: number }>(
        `/github/repositories/${repo.id}/analyze`,
        { branch: repo.default_branch }
      );
      pushToast({
        title: `Analyzed ${repo.full_name}`,
        message: `Scanned ${res.data.importedFiles} files on branch ${repo.default_branch}.`,
        variant: 'success',
      });
      navigate(`/projects/${res.data.project.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzingId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return repositories.filter((r) => {
      if (visibilityFilter === 'private' && !r.private) return false;
      if (visibilityFilter === 'public' && r.private) return false;
      if (!q) return true;
      return (
        r.full_name.toLowerCase().includes(q) ||
        (r.language || '').toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q)
      );
    });
  }, [repositories, searchTerm, visibilityFilter]);

  useEffect(() => {
    setPage(1);
  }, [searchTerm, visibilityFilter]);

  const REPO_PAGE_SIZE = 12;
  const pagedRepositories = useMemo(
    () => filtered.slice((page - 1) * REPO_PAGE_SIZE, page * REPO_PAGE_SIZE),
    [filtered, page]
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title={pipelinesFocus ? 'CI/CD Pipelines & GitHub Actions' : 'My Repositories'}
        description={
          pipelinesFocus
            ? 'Inspect GitHub Actions workflow runs, branch status, and CI failure diagnostics across your authorized repositories.'
            : 'Repositories explicitly authorized by your personal GitHub App installation. Inspect branches, workflow runs, and trigger isolated repairs.'
        }
        actions={
          <>
            {connected && (
              <button
                type="button"
                onClick={() => loadRepositories(true)}
                disabled={syncing}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'Syncing...' : 'Sync Repositories'}</span>
              </button>
            )}
            <Link
              to="/github"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium whitespace-nowrap"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>{connected ? 'Manage GitHub Connections' : 'Connect GitHub'}</span>
            </Link>
          </>
        }
      />

      <ErrorBanner message={error} />

      {loading ? (
        <SkeletonGrid count={3} />
      ) : !connected ? (
        <EmptyState
          icon={<FolderGit2 className="h-5 w-5" />}
          title="Authorize Your Personal GitHub Account"
          description={
            configStatus && !configStatus.oauthConfigured && !configStatus.appAuthConfigured
              ? `Every DeployMind user connects their own GitHub account via OAuth and selects specific repositories through the GitHub App installer. Server setup pending: ${configStatus.missingVars.join(', ')}.`
              : 'Every DeployMind user connects their own GitHub account via OAuth and selects specific repositories through the GitHub App installer. Your tokens and repository records stay strictly isolated.'
          }
          action={
            <div className="flex flex-wrap gap-3 justify-center">
              <Link
                to="/github"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>Go to GitHub Connections</span>
              </Link>
              <Link
                to="/projects"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <span>Upload ZIP Workspace Instead</span>
              </Link>
            </div>
          }
        />
      ) : (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {connection ? `Connected as @${connection.github_username} · ` : ''}
              {filtered.length} of {repositories.length} authorized repository(s)
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter repositories..."
                  className="h-8 pl-8 pr-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>

              <select
                value={visibilityFilter}
                onChange={(e) => setVisibilityFilter(e.target.value as 'all' | 'private' | 'public')}
                aria-label="Filter by visibility"
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
              >
                <option value="all">All visibility</option>
                <option value="private">Private only</option>
                <option value="public">Public only</option>
              </select>
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No repositories match the current filter. Try syncing or selecting repositories in GitHub Connections.
            </div>
          ) : (
            <>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {pagedRepositories.map((repo) => (
                <div
                  key={repo.id}
                  className="px-5 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-white/10 transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <FolderGit2 className="h-4 w-4 text-blue-500 shrink-0" />
                      <Link
                        to={`/repositories/${repo.id}`}
                        className="text-sm font-semibold text-slate-900 dark:text-white hover:text-blue-500 truncate"
                      >
                        {repo.full_name}
                      </Link>
                      <a
                        href={repo.html_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-slate-400 hover:text-blue-500"
                        aria-label={`Open ${repo.full_name} on GitHub`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                      {repo.project_status && <WorkflowStatusLabel status={repo.project_status} />}
                    </div>
                    {repo.description && (
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 line-clamp-1">
                        {repo.description}
                      </p>
                    )}
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {repo.private ? 'Private' : 'Public'} · {repo.language || 'Mixed'} · Branch:{' '}
                      <code className="font-mono">{repo.default_branch}</code>
                      {repo.linked_project_id && repo.issue_count !== undefined
                        ? ` · ${repo.issue_count} detected issue(s)`
                        : ''}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <Link
                      to={`/repositories/${repo.id}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#172238] whitespace-nowrap"
                    >
                      <GitBranch className="h-3.5 w-3.5" />
                      <span>{pipelinesFocus ? 'View Workflows' : 'Branches & Actions'}</span>
                    </Link>

                    <button
                      type="button"
                      onClick={() => handleAnalyzeRepo(repo)}
                      disabled={analyzingId === repo.id}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
                    >
                      <Play className="h-3 w-3" />
                      <span>{analyzingId === repo.id ? 'Analyzing...' : 'Analyze'}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <Pagination
              page={page}
              pageSize={REPO_PAGE_SIZE}
              totalItems={filtered.length}
              onPageChange={setPage}
            />
            </>
          )}
        </SurfaceCard>
      )}
    </div>
  );
}
