import React, { useEffect, useMemo, useState } from 'react';
import { Check, Eye, FileCode2, Play, Search } from 'lucide-react';
import {
  CodeViewer,
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { CodeReviewRow, Project } from '../types/deploymind.ts';

const PAGE_SIZE = 10;

export function CodeReviewPage() {
  const { pushToast } = useToast();
  const [reviews, setReviews] = useState<CodeReviewRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [updatingId, setUpdatingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const [revRes, projRes] = await Promise.all([
        apiClient.get<{ reviews: CodeReviewRow[] }>('/code-reviews'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setReviews(revRes.data.reviews);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(projRes.data.projects[0].id));
      }
      if (revRes.data.reviews.length > 0 && expandedId === null) {
        setExpandedId(revRes.data.reviews[0].id);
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

  const handleRunReview = async () => {
    if (!selectedProjectId) return;
    setRunning(true);
    setError('');
    try {
      const res = await apiClient.post<{ filesReviewed: number; reviews: CodeReviewRow[] }>(
        `/projects/${selectedProjectId}/code-review`
      );
      pushToast({
        title: 'AI Code Review Complete',
        message: `Reviewed ${res.data.filesReviewed} source file(s).`,
        variant: 'success',
      });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setRunning(false);
    }
  };

  const handleUpdateStatus = async (id: number, status: 'open' | 'acknowledged' | 'resolved') => {
    setUpdatingId(id);
    setError('');
    try {
      await apiClient.patch(`/code-reviews/${id}`, { status });
      setReviews((prev) => prev.map((r) => (r.id === id ? { ...r, status } : r)));
      pushToast({ title: `Marked finding as ${status}`, variant: 'info' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setUpdatingId(null);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return reviews
      .filter((r) => (statusFilter === 'ALL' ? true : r.status === statusFilter))
      .filter((r) => (categoryFilter === 'ALL' ? true : r.category === categoryFilter))
      .filter((r) =>
        q
          ? r.title.toLowerCase().includes(q) ||
            r.file_path.toLowerCase().includes(q) ||
            (r.project_name || '').toLowerCase().includes(q)
          : true
      );
  }, [reviews, statusFilter, categoryFilter, query]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, categoryFilter, query]);

  const paged = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, page]);

  const categories = useMemo(() => Array.from(new Set(reviews.map((r) => r.category))).sort(), [reviews]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI Code Review"
        description="Automated quality, duplication, maintainability, blocking I/O, and logic review grounded strictly in real repository files and line numbers."
        actions={
          <>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              aria-label="Select project to review"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs text-slate-900 dark:text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleRunReview}
              disabled={running || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{running ? 'Reviewing...' : 'Run Code Review'}</span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total Findings"
          value={reviews.length}
          detail="Across accessible repositories"
          icon={<FileCode2 className="h-4 w-4" />}
        />
        <MetricCard
          label="Open Review Items"
          value={reviews.filter((r) => r.status === 'open').length}
          detail="Awaiting engineer triage"
          icon={<Eye className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="High / Critical"
          value={reviews.filter((r) => r.severity === 'High' || r.severity === 'Critical').length}
          detail="Performance or logic risks"
          icon={<FileCode2 className="h-4 w-4" />}
          accentClass="text-red-500"
        />
        <MetricCard
          label="Resolved"
          value={reviews.filter((r) => r.status === 'resolved').length}
          detail="Addressed by team"
          icon={<Check className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
      </div>

      <SurfaceCard className="p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by file path, rule, or summary..."
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/45"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filter by category"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Statuses</option>
          <option value="open">Open</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="resolved">Resolved</option>
        </select>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<FileCode2 className="h-5 w-5" />}
          title="No code review findings"
          description="Select a project above and run AI Code Review to inspect code quality, duplication, and maintainability."
        />
      ) : (
        <SurfaceCard className="overflow-hidden">
          <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
            {paged.map((item) => {
              const isExpanded = expandedId === item.id;
              return (
                <div key={item.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      className="text-left min-w-0 flex-1"
                    >
                      <div className="flex flex-wrap items-center gap-2.5">
                        <SeverityLabel severity={item.severity} />
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">{item.title}</span>
                      </div>
                      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400 font-mono">
                        {item.project_name || `Project #${item.project_id}`} · {item.file_path}
                        {item.line_number ? `:${item.line_number}` : ''} · {item.category}
                      </div>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      <WorkflowStatusLabel status={item.status} />
                      {item.status !== 'acknowledged' && (
                        <button
                          type="button"
                          onClick={() => handleUpdateStatus(item.id, 'acknowledged')}
                          disabled={updatingId === item.id}
                          className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-white/12 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                        >
                          Acknowledge
                        </button>
                      )}
                      {item.status !== 'resolved' && (
                        <button
                          type="button"
                          onClick={() => handleUpdateStatus(item.id, 'resolved')}
                          disabled={updatingId === item.id}
                          className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-3 border-t border-slate-100 dark:border-white/12 grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs">
                      <div className="lg:col-span-6 space-y-2.5">
                        <div>
                          <div className="font-semibold text-slate-500 dark:text-slate-400">Analysis</div>
                          <p className="mt-1 text-slate-700 dark:text-slate-200 leading-relaxed">{item.description}</p>
                        </div>
                        <div>
                          <div className="font-semibold text-slate-500 dark:text-slate-400">Recommendation</div>
                          <p className="mt-1 text-slate-700 dark:text-slate-200 leading-relaxed">
                            {item.recommendation}
                          </p>
                        </div>
                      </div>
                      <div className="lg:col-span-6">
                        {item.code_snippet && (
                          <div className="rounded-lg border border-slate-200 dark:border-white/12 overflow-hidden">
                            <CodeViewer
                              code={item.code_snippet}
                              filePath={item.file_path}
                              maxHeightClass="max-h-44"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} totalItems={filtered.length} onPageChange={setPage} />
        </SurfaceCard>
      )}
    </div>
  );
}
