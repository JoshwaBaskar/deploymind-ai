import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlink,
} from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  GitHubConfigStatus,
  GitHubConnectionSummary,
  GitHubInstallationRecord,
  GitHubRepositoryRecord,
} from '../types/deploymind.ts';

interface ConnectionsPayload {
  connected: boolean;
  connection: GitHubConnectionSummary | null;
  installations: GitHubInstallationRecord[];
  authorizedRepoCount: number;
  configStatus: GitHubConfigStatus;
  callbackUrl: string;
}

function GitHubMark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 0.5C5.37 0.5 0 5.87 0 12.5C0 17.8 3.44 22.3 8.21 23.89C8.81 24 9.03 23.63 9.03 23.31C9.03 23.02 9.02 22.07 9.01 21.05C5.67 21.78 4.97 19.63 4.97 19.63C4.42 18.24 3.64 17.87 3.64 17.87C2.55 17.13 3.72 17.14 3.72 17.14C4.92 17.23 5.56 18.38 5.56 18.38C6.63 20.21 8.37 19.68 9.06 19.37C9.17 18.6 9.48 18.07 9.82 17.77C7.16 17.47 4.36 16.44 4.36 11.84C4.36 10.53 4.83 9.46 5.6 8.62C5.48 8.32 5.06 7.09 5.72 5.44C5.72 5.44 6.73 5.12 9.02 6.67C9.98 6.4 11 6.27 12.02 6.26C13.04 6.27 14.06 6.4 15.02 6.67C17.31 5.12 18.32 5.44 18.32 5.44C18.98 7.09 18.56 8.32 18.44 8.62C19.21 9.46 19.68 10.53 19.68 11.84C19.68 16.45 16.87 17.46 14.2 17.76C14.63 18.13 15.01 18.85 15.01 19.97C15.01 21.57 14.99 22.86 14.99 23.31C14.99 23.63 15.21 24.01 15.82 23.89C20.58 22.3 24 17.8 24 12.5C24 5.87 18.63 0.5 12 0.5Z" />
    </svg>
  );
}

function parseUtcTimestamp(raw: string): Date {
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  return new Date(normalized.endsWith('Z') ? normalized : `${normalized}Z`);
}

export function GitHubConnectionsPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [data, setData] = useState<ConnectionsPayload | null>(null);
  const [repositories, setRepositories] = useState<GitHubRepositoryRecord[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'private' | 'public'>('all');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);
  const [connectingMode, setConnectingMode] = useState<'oauth' | 'install' | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [error, setError] = useState('');

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const loadAll = useCallback(async (syncRepos = false) => {
    if (syncRepos) {
      setSyncing(true);
    } else {
      setLoading(true);
    }
    setError('');
    try {
      const [connRes, repoRes] = await Promise.all([
        apiClient.get<ConnectionsPayload>('/github/connections'),
        apiClient.get<{ repositories: GitHubRepositoryRecord[] }>('/github/repositories', {
          params: syncRepos ? { sync: 'true' } : undefined,
        }),
      ]);
      setData(connRes.data);
      setRepositories(repoRes.data.repositories);
      setAvatarFailed(false);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    loadAll(false);
  }, [loadAll]);

  


  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      // Accept messages only from the same origin serving this app (works for both local & production).
      const allowedOrigins = new Set<string>([window.location.origin]);
      if (data?.callbackUrl) {
        try {
          allowedOrigins.add(new URL(data.callbackUrl).origin);
        } catch {
          // Ignore malformed callback URL
        }
      }
      if (!allowedOrigins.has(event.origin)) {
        return;
      }

      // Accept messages only from the popup opened by this page.
      if (!popupRef.current || event.source !== popupRef.current) {
        return;
      }

      if (event.data?.provider !== 'github') {
        return;
      }

      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnectingMode(null);
        setError('');

        pushToast({
          title: 'GitHub connected',
          message: 'Authorization verified and repositories synchronized.',
          variant: 'success',
        });

        loadAll(true);
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnectingMode(null);
        setError(event.data.error || 'GitHub authorization failed.');
      }
    };

    window.addEventListener('message', handleMessage);

    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [data?.callbackUrl, loadAll, pushToast, stopPolling]);

  const startGitHubFlow = async (mode: 'oauth' | 'install') => {
    setError('');
    setConnectingMode(mode);

    // Close any stale popup from a previous interrupted attempt.
    if (popupRef.current && !popupRef.current.closed) {
      popupRef.current.close();
    }
    stopPolling();

    // Open synchronously during the user's button click so popup blockers allow it.
    // Do NOT pass `noopener=no` — presence of the `noopener` keyword disables window.opener in some browsers.
    const popup = window.open(
      'about:blank',
      'deploymind_github_oauth',
      'width=680,height=760,resizable=yes,scrollbars=yes'
    );

    if (!popup) {
      setConnectingMode(null);
      setError('Popup blocked by browser. Allow popups for this site to authorize GitHub.');
      return;
    }

    popupRef.current = popup;

    try {
      const res = await apiClient.get<{ url: string }>('/github/connect', {
        params: { mode },
        withCredentials: true,
      });

      if (!res.data.url || !res.data.url.startsWith('https://github.com/')) {
        throw new Error('Server returned an unexpected GitHub authorization URL.');
      }

      if (popup.closed) {
        throw new Error('GitHub authorization window was closed.');
      }

      // Navigate the already-open popup to GitHub.
      popup.location.href = res.data.url;

      pollTimerRef.current = window.setInterval(() => {
        if (!popup.closed) return;

        stopPolling();
        popupRef.current = null;
        setConnectingMode(null);
        loadAll(false);
      }, 500);
    } catch (err) {
      stopPolling();
      if (!popup.closed) {
        popup.close();
      }
      popupRef.current = null;
      setConnectingMode(null);
      setError(extractErrorMessage(err));
    }
  };

  const handleDisconnectAll = async () => {
    setError('');
    try {
      await apiClient.post('/github/disconnect');
      pushToast({ title: 'GitHub disconnected', message: 'Installations and synced tokens removed.', variant: 'info' });
      await loadAll(false);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleDisconnectInstallation = async (installationId: number) => {
    setError('');
    try {
      await apiClient.post('/github/disconnect', { installationId });
      pushToast({ title: `Installation #${installationId} disconnected`, variant: 'info' });
      await loadAll(false);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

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
        message: `${res.data.importedFiles} files scanned on branch ${repo.default_branch}.`,
        variant: 'success',
      });
      navigate(`/projects/${res.data.project.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzingId(null);
    }
  };

  const filteredRepos = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return repositories.filter((r) => {
      if (visibilityFilter === 'private' && !r.private) return false;
      if (visibilityFilter === 'public' && r.private) return false;
      if (!q) return true;
      return (
        r.full_name.toLowerCase().includes(q) ||
        r.owner_login.toLowerCase().includes(q) ||
        (r.language || '').toLowerCase().includes(q)
      );
    });
  }, [repositories, searchTerm, visibilityFilter]);

  const latestSync = repositories.reduce<string | null>((latest, r) => {
    if (!r.last_synced_at) return latest;
    if (!latest || r.last_synced_at > latest) return r.last_synced_at;
    return latest;
  }, null);

  const config = data?.configStatus;
  const isConfigured = Boolean(config?.oauthConfigured || config?.appAuthConfigured);

  return (
    <div className="space-y-6">
      <PageHeader
        title="GitHub Connections"
        description="Authorize your personal GitHub account and grant least-privilege GitHub App access to selected repositories."
        actions={
          <>
            {data?.connected && (
              <button
                type="button"
                onClick={() => loadAll(true)}
                disabled={syncing}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                <span>{syncing ? 'Synchronizing...' : 'Sync Repositories'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => startGitHubFlow('install')}
              disabled={connectingMode !== null}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-white/10 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{connectingMode === 'install' ? 'Opening Installer...' : 'Select Repositories'}</span>
            </button>
            <button
              type="button"
              onClick={() => startGitHubFlow('oauth')}
              disabled={connectingMode !== null}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
            >
              <GitHubMark className="h-3.5 w-3.5" />
              <span>
                {connectingMode === 'oauth'
                  ? 'Authorizing...'
                  : data?.connected
                  ? 'Reconnect GitHub'
                  : 'Connect GitHub'}
              </span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      {/* Missing Credentials Banner */}
      {config && !isConfigured && (
        <SurfaceCard className="p-5 border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/20 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>GitHub App Credentials Required</span>
          </div>
          <p className="text-xs text-amber-800/90 dark:text-amber-200/80 leading-relaxed">
            Configure the GitHub App environment secrets on the server before authorizing user accounts:
          </p>
          <div className="font-mono text-xs text-amber-900 dark:text-amber-100 bg-white/80 dark:bg-[#172B46]/70 p-3 rounded-lg border border-amber-500/30 space-y-1">
            <div>Missing secrets: {config.missingVars.join(', ')}</div>
            <div className="text-slate-600 dark:text-slate-400">
              OAuth Callback URL: <span className="select-all text-slate-900 dark:text-slate-200">{data?.callbackUrl}</span>
            </div>
          </div>
        </SurfaceCard>
      )}

      {/* Primary Connection Card + Metrics */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <SurfaceCard className="lg:col-span-6 p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="h-11 w-11 rounded-xl border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 flex items-center justify-center text-slate-900 dark:text-white shrink-0">
                <GitHubMark className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2.5">
                  <span className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    GitHub Account
                  </span>
                  <WorkflowStatusLabel status={data?.connected ? 'active' : 'pending'} />
                </div>
                {data?.connection ? (
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {data.connection.avatar_url && !avatarFailed ? (
                      <img
                        src={data.connection.avatar_url}
                        alt={data.connection.github_username}
                        referrerPolicy="no-referrer"
                        onError={() => setAvatarFailed(true)}
                        className="h-4 w-4 rounded object-cover shrink-0"
                      />
                    ) : null}
                    <span className="font-medium text-slate-700 dark:text-slate-200">
                      @{data.connection.github_username}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{data.connection.auth_mode}</span>
                  </div>
                ) : (
                  <div className="mt-1 text-xs text-slate-500">
                    Not yet connected. Click Connect GitHub to authorize your account.
                  </div>
                )}
              </div>
            </div>

            {data?.connected && (
              <button
                type="button"
                onClick={handleDisconnectAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-500/40 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 shrink-0"
              >
                <Unlink className="h-3.5 w-3.5" />
                <span>Disconnect</span>
              </button>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-white/12 flex items-center gap-2 text-xs text-slate-500">
            <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" />
            <span>User OAuth tokens are AES-256-GCM encrypted; installation tokens are minted on demand.</span>
          </div>
        </SurfaceCard>

        <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <MetricCard
            label="Authorized Repos"
            value={data?.authorizedRepoCount ?? 0}
            detail="Scoped to your user"
            icon={<FolderGit2 className="h-4 w-4" />}
          />
          <MetricCard
            label="App Installations"
            value={data?.installations.length ?? 0}
            detail="Personal & org accounts"
            icon={<Link2 className="h-4 w-4" />}
            accentClass="text-violet-500"
          />
          <MetricCard
            label="Last Sync"
            value={latestSync ? parseUtcTimestamp(latestSync).toLocaleDateString() : 'Never'}
            detail={latestSync ? parseUtcTimestamp(latestSync).toLocaleTimeString() : 'Awaiting sync'}
            icon={<RefreshCw className="h-4 w-4" />}
            accentClass="text-emerald-500"
          />
        </div>
      </div>

      {/* Installations List */}
      <SurfaceCard className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            GitHub App Installations ({data?.installations.length ?? 0})
          </h2>
          <span className="text-xs text-slate-500">Multi-account &amp; organization installations supported</span>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500">Loading installations...</div>
        ) : !data || data.installations.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">
            No GitHub App installations linked to your user yet. Use &ldquo;Connect GitHub&rdquo; or &ldquo;Select Repositories&rdquo; above to authorize repositories.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
            {data.installations.map((inst) => (
              <div key={inst.id} className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  {inst.account_avatar_url ? (
                    <img
                      src={inst.account_avatar_url}
                      alt={inst.account_login}
                      referrerPolicy="no-referrer"
                      className="h-8 w-8 rounded-lg object-cover shrink-0"
                    />
                  ) : (
                    <span className="h-8 w-8 rounded-lg bg-slate-200 dark:bg-[#131c31] text-xs font-semibold flex items-center justify-center shrink-0">
                      {inst.account_login[0]?.toUpperCase() || 'I'}
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {inst.account_login}
                      </span>
                      <WorkflowStatusLabel status={inst.status === 'active' ? 'active' : inst.status} />
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500 tabular-nums">
                      Installation #{inst.installation_id} · {inst.account_type} · Scope: {inst.repository_selection} · {inst.repo_count} repo(s)
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDisconnectInstallation(inst.installation_id)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs text-red-600 dark:text-red-400 hover:bg-red-500/10 shrink-0"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>

      {/* Repository Listing with Search, Filtering & Analyze Action */}
      <SurfaceCard className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white tabular-nums">
            Authorized Repositories ({filteredRepos.length} of {repositories.length})
          </h2>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search repositories, owners, languages..."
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

        {repositories.length === 0 ? (
          <EmptyState
            icon={<FolderGit2 className="h-5 w-5" />}
            title="No repositories synchronized"
            description="Connect your GitHub account above to synchronize authorized repositories, or upload a ZIP workspace on the Projects page."
            action={
              <Link
                to="/projects"
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                Open Projects &amp; ZIP Upload
              </Link>
            }
          />
        ) : filteredRepos.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No repositories match the current search filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-3 font-medium">Repository</th>
                  <th className="px-5 py-3 font-medium">Owner</th>
                  <th className="px-5 py-3 font-medium">Language</th>
                  <th className="px-5 py-3 font-medium">Visibility</th>
                  <th className="px-5 py-3 font-medium">Default Branch</th>
                  <th className="px-5 py-3 font-medium">Last Synced</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                {filteredRepos.map((repo) => (
                  <tr key={repo.id} className="hover:bg-slate-50 dark:hover:bg-white/5">
                    <td className="px-5 py-3 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Link to={`/repositories/${repo.id}`} className="hover:text-blue-500">
                          {repo.name}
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
                      </div>
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {repo.owner_login}
                    </td>
                    <td className="px-5 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {repo.language || 'Mixed'}
                    </td>
                    <td className="px-5 py-3 text-slate-500 whitespace-nowrap">
                      {repo.private ? 'Private' : 'Public'}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {repo.default_branch}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {repo.last_synced_at ? parseUtcTimestamp(repo.last_synced_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <Link
                          to={`/repositories/${repo.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-white/12 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
                        >
                          <GitBranch className="h-3 w-3" />
                          <span>Branches</span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => handleAnalyzeRepo(repo)}
                          disabled={analyzingId === repo.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md dm-btn-primary disabled:opacity-50 font-medium"
                        >
                          <Play className="h-3 w-3" />
                          <span>{analyzingId === repo.id ? 'Analyzing...' : 'Analyze'}</span>
                        </button>
                      </div>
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
