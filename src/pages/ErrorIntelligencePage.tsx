import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight, Search, ShieldAlert, Terminal, Wrench } from 'lucide-react';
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
import type { DetectedIssue, Project } from '../types/deploymind.ts';

const SEVERITY_ORDER: Record<string, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
  Informational: 4,
};

const ISSUES_PAGE_SIZE = 10;

export function ErrorIntelligencePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [issues, setIssues] = useState<DetectedIssue[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [generatingId, setGeneratingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  // Filters
  const [severityFilter, setSeverityFilter] = useState<string>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [projectFilter, setProjectFilter] = useState<string>(searchParams.get('projectId') || 'ALL');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<'severity' | 'newest'>('severity');
  const [page, setPage] = useState(1);

  // Stack trace & log debugger
  const [showLogDebugger, setShowLogDebugger] = useState(false);
  const [debugProjectId, setDebugProjectId] = useState('');
  const [logInput, setLogInput] = useState('');
  const [debuggingLogs, setDebuggingLogs] = useState(false);
  const [logDiagnosis, setLogDiagnosis] = useState<{
    matchedFiles: Array<{ filePath: string; lineNumber: number | null; excerpt: string }>;
    errorSummary: string;
    rootCause: string;
    suggestedFix: string;
    certainty: string;
    providerUsed: string;
  } | null>(null);

  const loadData = async () => {
    setLoading(true);
    try {
      const [issRes, projRes] = await Promise.all([
        apiClient.get<{ issues: DetectedIssue[] }>('/issues'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setIssues(issRes.data.issues);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !debugProjectId) {
        setDebugProjectId(String(projRes.data.projects[0].id));
      }

      const targetId = Number(searchParams.get('issueId'));
      if (targetId && issRes.data.issues.some((i) => i.id === targetId)) {
        setExpandedId(targetId);
      } else if (issRes.data.issues.length > 0 && expandedId === null) {
        setExpandedId(issRes.data.issues[0].id);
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

  const issueIdParam = searchParams.get('issueId');
  const projectIdParam = searchParams.get('projectId');
  useEffect(() => {
    if (projectIdParam) {
      setProjectFilter(projectIdParam);
    }
    const targetId = Number(issueIdParam);
    if (targetId && issues.some((i) => i.id === targetId)) {
      setExpandedId(targetId);
    }
  }, [issueIdParam, projectIdParam, issues]);

  const categories = useMemo(
    () => Array.from(new Set(issues.map((i) => i.category))).sort(),
    [issues]
  );

  const filteredIssues = useMemo(() => {
    const q = query.trim().toLowerCase();
    return issues
      .filter((i) => (severityFilter === 'ALL' ? true : i.severity === severityFilter))
      .filter((i) => (categoryFilter === 'ALL' ? true : i.category === categoryFilter))
      .filter((i) => (statusFilter === 'ALL' ? true : i.repair_status === statusFilter))
      .filter((i) => (projectFilter === 'ALL' ? true : String(i.project_id) === projectFilter))
      .filter((i) =>
        q
          ? i.title.toLowerCase().includes(q) ||
            (i.file_path || '').toLowerCase().includes(q) ||
            (i.project_name || '').toLowerCase().includes(q) ||
            i.error_message.toLowerCase().includes(q)
          : true
      )
      .sort((a, b) => {
        if (sortBy === 'severity') {
          return (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
        }
        return b.id - a.id;
      });
  }, [issues, severityFilter, categoryFilter, statusFilter, projectFilter, query, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [severityFilter, categoryFilter, statusFilter, projectFilter, query, sortBy]);

  const pagedIssues = useMemo(() => {
    const start = (page - 1) * ISSUES_PAGE_SIZE;
    return filteredIssues.slice(start, start + ISSUES_PAGE_SIZE);
  }, [filteredIssues, page]);

  const handleGenerateRepair = async (issue: DetectedIssue) => {
    setGeneratingId(issue.id);
    setError('');
    try {
      const res = await apiClient.post<{ repair: { id: number } }>(`/issues/${issue.id}/repair`);
      pushToast({
        title: 'Repair Proposal Staged',
        message: `Opening isolated diff workspace for ${issue.file_path || issue.title}.`,
        variant: 'success',
      });
      await loadData();
      navigate(`/repairs?repairId=${res.data.repair.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setGeneratingId(null);
    }
  };

  const handleAnalyzeLogs = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!debugProjectId || !logInput.trim()) return;
    setDebuggingLogs(true);
    setError('');
    try {
      const res = await apiClient.post<{ diagnosis: typeof logDiagnosis }>(
        `/projects/${debugProjectId}/debug-logs`,
        { logs: logInput }
      );
      setLogDiagnosis(res.data.diagnosis);
      pushToast({ title: 'Log & Stack Trace Analyzed', variant: 'success' });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setDebuggingLogs(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Bug Detection &amp; Log Debugger"
        description="Inspect confirmed vs. potential defects, security vulnerabilities, and paste application logs or stack traces to correlate failing lines."
        actions={
          <button
            type="button"
            onClick={() => setShowLogDebugger((s) => !s)}
            className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
          >
            <Terminal className="h-3.5 w-3.5 text-blue-500" />
            <span>{showLogDebugger ? 'Hide Stack Trace Debugger' : 'Analyze Stack Trace / Logs'}</span>
          </button>
        }
      />

      {showLogDebugger && (
        <SurfaceCard className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Stack Trace &amp; Application Log Debugger
            </h2>
            <select
              value={debugProjectId}
              onChange={(e) => setDebugProjectId(e.target.value)}
              aria-label="Target project for log analysis"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <form onSubmit={handleAnalyzeLogs} className="space-y-3">
            <textarea
              rows={4}
              value={logInput}
              onChange={(e) => setLogInput(e.target.value)}
              placeholder="Paste Python traceback, Node.js error stack, or stderr output..."
              className="w-full p-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={debuggingLogs || !logInput.trim() || !debugProjectId}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
            >
              <Terminal className="h-3.5 w-3.5" />
              <span>{debuggingLogs ? 'Correlating Trace...' : 'Diagnose Stack Trace'}</span>
            </button>
          </form>

          {logDiagnosis && (
            <div className="p-4 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white">{logDiagnosis.errorSummary}</span>
                <span className="font-mono text-[11px] text-[#263D65] dark:text-[#55D8E5] capitalize">
                  Certainty: {logDiagnosis.certainty} · {logDiagnosis.providerUsed}
                </span>
              </div>
              <p className="text-slate-700 dark:text-slate-200">
                <strong>Root Cause:</strong> {logDiagnosis.rootCause}
              </p>
              <p className="text-slate-700 dark:text-slate-200">
                <strong>Suggested Fix:</strong> {logDiagnosis.suggestedFix}
              </p>
              {logDiagnosis.matchedFiles.length > 0 && (
                <div className="pt-2 space-y-2">
                  {logDiagnosis.matchedFiles.map((mf, i) => (
                    <div key={i} className="rounded border border-slate-200 dark:border-white/12 overflow-hidden">
                      <div className="px-3 py-1 bg-slate-100 dark:bg-[#172B46]/65 font-mono text-[11px] text-slate-500">
                        Matched Frame: {mf.filePath}:{mf.lineNumber ?? '?'}
                      </div>
                      <CodeViewer code={mf.excerpt} filePath={mf.filePath} maxHeightClass="max-h-32" />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </SurfaceCard>
      )}

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total Findings"
          value={issues.length}
          detail="Across analyzed workspaces"
          icon={<ShieldAlert className="h-4 w-4" />}
        />
        <MetricCard
          label="Critical & High"
          value={issues.filter((i) => i.severity === 'Critical' || i.severity === 'High').length}
          detail="Highest remediation priority"
          icon={<ShieldAlert className="h-4 w-4" />}
          accentClass="text-red-500"
        />
        <MetricCard
          label="Open Issues"
          value={issues.filter((i) => i.repair_status === 'open').length}
          detail="Awaiting repair proposal"
          icon={<Wrench className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="Repaired"
          value={issues.filter((i) => i.repair_status === 'repaired').length}
          detail="Verified on isolated branch"
          icon={<Wrench className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
      </div>

      {/* Filter Toolbar */}
      <SurfaceCard className="p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by file, project, message, or issue title..."
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/45"
          />
        </div>

        <select
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          aria-label="Filter by project"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Projects</option>
          {projects.map((p) => (
            <option key={p.id} value={String(p.id)}>
              {p.name}
            </option>
          ))}
        </select>

        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          aria-label="Filter by severity"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Severities</option>
          <option value="Critical">Critical</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
          <option value="Low">Low</option>
          <option value="Informational">Informational</option>
        </select>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filter by category"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Categories</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by repair status"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Statuses</option>
          <option value="open">Open</option>
          <option value="proposed">Proposed</option>
          <option value="repaired">Repaired</option>
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as 'severity' | 'newest')}
          aria-label="Sort order"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="severity">Sort: Highest Severity</option>
          <option value="newest">Sort: Most Recent</option>
        </select>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : filteredIssues.length === 0 ? (
        <EmptyState
          icon={<Search className="h-5 w-5" />}
          title="No matching issues"
          description="Try clearing a filter or run static and AI analysis on a project workspace to detect issues."
        />
      ) : (
        <SurfaceCard className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium tabular-nums">
              Showing {filteredIssues.length} of {issues.length} issue(s)
            </span>
            <span>Click any row to inspect root cause and suggested repair</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#090e1a]">
                <tr>
                  <th className="py-3 pl-4 pr-2 w-8" />
                  <th className="py-3 px-3 font-medium">Severity</th>
                  <th className="py-3 px-3 font-medium">Issue</th>
                  <th className="py-3 px-3 font-medium">Category</th>
                  <th className="py-3 px-3 font-medium">Repository</th>
                  <th className="py-3 px-3 font-medium">Location</th>
                  <th className="py-3 px-3 font-medium">Repair</th>
                  <th className="py-3 pl-3 pr-5 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                {pagedIssues.map((issue) => {
                  const isExpanded = expandedId === issue.id;
                  return (
                    <React.Fragment key={issue.id}>
                      <tr
                        onClick={() => setExpandedId(isExpanded ? null : issue.id)}
                        className={`cursor-pointer transition-colors ${
                          isExpanded
                            ? 'bg-blue-50/70 dark:bg-blue-500/10'
                            : 'hover:bg-slate-50 dark:hover:bg-white/10'
                        }`}
                      >
                        <td className="py-3 pl-4 pr-2 text-slate-400">
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 text-blue-500" />
                          ) : (
                            <ChevronRight className="h-4 w-4" />
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <SeverityLabel severity={issue.severity} />
                        </td>
                        <td className="py-3 px-3 min-w-[220px] max-w-sm">
                          <div className="font-medium text-slate-900 dark:text-white truncate">{issue.title}</div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {issue.issue_code}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {issue.category}
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {issue.project_name || `Project #${issue.project_id}`}
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {issue.file_path || 'Config'}
                          {issue.line_number ? `:${issue.line_number}` : ''}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <WorkflowStatusLabel status={issue.repair_status} />
                        </td>
                        <td
                          className="py-3 pl-3 pr-5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => handleGenerateRepair(issue)}
                            disabled={generatingId === issue.id}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
                          >
                            <Wrench className="h-3 w-3" />
                            <span>{generatingId === issue.id ? 'Generating...' : 'Propose Repair'}</span>
                          </button>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/80 dark:bg-[#080d18]">
                          <td colSpan={8} className="p-5 border-t border-slate-200 dark:border-white/12">
                            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                              <div className="lg:col-span-7 space-y-3">
                                <div>
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    Error Message
                                  </div>
                                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                                    {issue.error_message}
                                  </p>
                                </div>
                                <div>
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    Root Cause
                                  </div>
                                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                                    {issue.root_cause}
                                  </p>
                                </div>
                                <div>
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    AI Explanation
                                  </div>
                                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                                    {issue.ai_explanation}
                                  </p>
                                </div>
                                <div>
                                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    Suggested Fix
                                  </div>
                                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                                    {issue.suggested_solution}
                                  </p>
                                </div>
                              </div>

                              <div className="lg:col-span-5 space-y-3">
                                {issue.code_snippet && (
                                  <div className="rounded-lg border border-slate-200 dark:border-white/12 overflow-hidden">
                                    <div className="px-3 py-1.5 bg-slate-100 dark:bg-[#172B46]/65 border-b border-slate-200 dark:border-white/12 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                      {issue.file_path || 'Source Snippet'}
                                      {issue.line_number ? `:${issue.line_number}` : ''}
                                    </div>
                                    <CodeViewer
                                      code={issue.code_snippet}
                                      filePath={issue.file_path || undefined}
                                      maxHeightClass="max-h-48"
                                    />
                                  </div>
                                )}

                                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 flex flex-wrap items-center justify-between gap-3">
                                  <div className="space-y-1">
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                      Confidence: <strong className="text-slate-900 dark:text-white">{issue.confidence}%</strong> ·{' '}
                                      Certainty:{' '}
                                      <strong className="text-slate-900 dark:text-white capitalize">
                                        {(issue as DetectedIssue & { finding_certainty?: string }).finding_certainty || 'confirmed'}
                                      </strong>
                                    </div>
                                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                                      <span>Verification:</span>
                                      <WorkflowStatusLabel status={issue.verification_status} />
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => handleGenerateRepair(issue)}
                                    disabled={generatingId === issue.id}
                                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap"
                                  >
                                    <Wrench className="h-3.5 w-3.5" />
                                    <span>{generatingId === issue.id ? 'Generating Patch...' : 'Propose Repair'}</span>
                                  </button>
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={page}
            pageSize={ISSUES_PAGE_SIZE}
            totalItems={filteredIssues.length}
            onPageChange={setPage}
          />
        </SurfaceCard>
      )}
    </div>
  );
}
