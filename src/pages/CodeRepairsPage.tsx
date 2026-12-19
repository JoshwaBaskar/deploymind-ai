import React, { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Check,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitPullRequest,
  RotateCcw,
  ShieldCheck,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react';
import {
  CodeViewer,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { HighlightedLine } from '../components/SyntaxHighlighter.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { RepairFile, RepairSuggestion, VerificationResult } from '../types/deploymind.ts';

const QUEUE_PAGE_SIZE = 8;

function UnifiedDiffViewer({ diffText, filePath }: { diffText: string; filePath?: string }) {
  const lines = diffText.split('\n');
  return (
    <div className="overflow-auto bg-[#0f1d33] text-xs font-mono leading-relaxed max-h-[480px]">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => {
            const isAdd = line.startsWith('+') && !line.startsWith('+++');
            const isDel = line.startsWith('-') && !line.startsWith('---');
            const isHunk = line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++');
            const codeBody = isAdd || isDel ? line.slice(1) || ' ' : line || ' ';
            return (
              <tr
                key={idx}
                className={
                  isAdd
                    ? 'bg-emerald-950/55 text-emerald-200'
                    : isDel
                    ? 'bg-red-950/55 text-red-200'
                    : isHunk
                    ? 'bg-blue-950/35 text-blue-300'
                    : 'text-slate-300 hover:bg-slate-900/60'
                }
              >
                <td className="select-none text-right pr-3 pl-3 py-0.5 text-[11px] text-slate-600 tabular-nums w-12 align-top border-r border-slate-800/80">
                  {idx + 1}
                </td>
                <td
                  className={`select-none w-6 text-center py-0.5 font-semibold align-top ${
                    isAdd ? 'text-emerald-400' : isDel ? 'text-red-400' : isHunk ? 'text-blue-400' : 'text-slate-600'
                  }`}
                >
                  {isAdd ? '+' : isDel ? '-' : ' '}
                </td>
                <td className="pr-4 py-0.5 whitespace-pre font-mono">
                  {isHunk ? line : <HighlightedLine line={codeBody} filePath={filePath} />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CodeRepairsPage() {
  const [searchParams] = useSearchParams();
  const { pushToast } = useToast();
  const [repairs, setRepairs] = useState<RepairSuggestion[]>([]);
  const [selected, setSelected] = useState<RepairSuggestion | null>(null);
  const [files, setFiles] = useState<RepairFile[]>([]);
  const [activeFileId, setActiveFileId] = useState<number | null>(null);
  const [verifications, setVerifications] = useState<VerificationResult[]>([]);
  const [viewMode, setViewMode] = useState<'diff' | 'split' | 'original' | 'proposed'>('diff');
  const [queueFilter, setQueueFilter] = useState<'all' | 'pending' | 'verified' | 'prs'>('all');
  const [queuePage, setQueuePage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const [error, setError] = useState('');

  const loadRepairDetail = async (id: number) => {
    try {
      const res = await apiClient.get<{
        repair: RepairSuggestion;
        files: RepairFile[];
        verifications: VerificationResult[];
      }>(`/repairs/${id}`);
      setSelected(res.data.repair);
      setFiles(res.data.files);
      setActiveFileId(res.data.files[0]?.id ?? null);
      setVerifications(res.data.verifications);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const loadList = async (selectId?: number) => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ repairs: RepairSuggestion[] }>('/repairs');
      setRepairs(res.data.repairs);
      const targetId = selectId || Number(searchParams.get('repairId')) || res.data.repairs[0]?.id;
      if (targetId) {
        await loadRepairDetail(targetId);
      } else {
        setSelected(null);
        setFiles([]);
        setVerifications([]);
      }
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadList();
  }, []);

  const repairIdParam = searchParams.get('repairId');
  useEffect(() => {
    const requestedId = Number(repairIdParam);
    if (requestedId && selected?.id !== requestedId) {
      loadRepairDetail(requestedId);
    }
  }, [repairIdParam]);

  useEffect(() => {
    setQueuePage(1);
  }, [queueFilter]);

  const handleApproveAndVerify = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post<{
        branchName: string;
        commitSha: string | null;
        allPassed: boolean;
        status?: string;
        verificationResults?: Array<{ exit_code: number; passed: number; notes?: string }>;
      }>(`/repairs/${selected.id}/approve`);
      const wasSkipped =
        res.data.status === 'unverified' ||
        (res.data.verificationResults || []).some((v) => v.exit_code === -1 && v.passed === 0);
      pushToast({
        title: res.data.allPassed
          ? 'Repair Verified on Isolated Branch'
          : wasSkipped
          ? 'Verification Not Executed'
          : 'Verification Detected Failure',
        message: res.data.allPassed
          ? `Committed to ${res.data.branchName}${res.data.commitSha ? ` (${res.data.commitSha})` : ''} and all checks passed.`
          : wasSkipped
          ? 'Untrusted test execution is disabled without an isolated container sandbox. Patch remains unverified on branch.'
          : 'Verification checks failed; workspace changes were safely rolled back.',
        variant: res.data.allPassed ? 'success' : wasSkipped ? 'info' : 'error',
      });
      await loadList(selected.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    if (!selected) return;
    setRejectConfirmOpen(false);
    setBusy(true);
    setError('');
    try {
      await apiClient.post(`/repairs/${selected.id}/reject`);
      pushToast({ title: 'Repair proposal rejected', variant: 'info' });
      await loadList(selected.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post<{ repair: { id: number } }>(`/issues/${selected.issue_id}/repair`);
      pushToast({ title: 'Fresh repair proposal generated', variant: 'success' });
      await loadList(res.data.repair.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePR = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const res = await apiClient.post<{ prNumber: number; prUrl: string }>(`/repairs/${selected.id}/create-pr`);
      pushToast({
        title: `Pull Request #${res.data.prNumber} Created`,
        message: res.data.prUrl,
        variant: 'success',
      });
      await loadList(selected.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const filteredRepairs = useMemo(
    () =>
      repairs.filter((r) => {
        if (queueFilter === 'pending') return r.status === 'pending' || r.status === 'approved';
        if (queueFilter === 'verified') return r.status === 'verified';
        if (queueFilter === 'prs') return Boolean(r.pr_url) || r.status === 'pr_created';
        return true;
      }),
    [repairs, queueFilter]
  );

  const pagedRepairs = useMemo(() => {
    const start = (queuePage - 1) * QUEUE_PAGE_SIZE;
    return filteredRepairs.slice(start, start + QUEUE_PAGE_SIZE);
  }, [filteredRepairs, queuePage]);

  const activeFile = files.find((f) => f.id === activeFileId) || files[0] || null;
  const passedVerifications = verifications.filter((v) => v.passed === 1).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Code Repair &amp; Pull Request Workspace"
        description="Inspect modified file trees, syntax-highlighted diffs, confidence reasoning, and sandbox verification logs. Main branches are never mutated without explicit approval."
        actions={
          <Link
            to="/errors"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
          >
            <Wrench className="h-3.5 w-3.5" />
            <span>Browse Issues</span>
          </Link>
        }
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Repair Proposals"
          value={repairs.length}
          detail="Generated patches across projects"
          icon={<Wrench className="h-4 w-4" />}
        />
        <MetricCard
          label="Pending Review"
          value={repairs.filter((r) => r.status === 'pending' || r.status === 'approved').length}
          detail="Awaiting human decision"
          icon={<GitBranch className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="Sandbox Verified"
          value={repairs.filter((r) => r.status === 'verified' || r.status === 'pr_created').length}
          detail="Passed automated checks"
          icon={<ShieldCheck className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
        <MetricCard
          label="Pull Requests Opened"
          value={repairs.filter((r) => Boolean(r.pr_url)).length}
          detail="Linked to GitHub branches"
          icon={<GitPullRequest className="h-4 w-4" />}
          accentClass="text-violet-500"
        />
      </div>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : repairs.length === 0 ? (
        <EmptyState
          icon={<Wrench className="h-5 w-5" />}
          title="No repair proposals generated yet"
          description="Open Error Intelligence, inspect any detected issue, and select Propose Repair to stage an isolated branch patch."
          action={
            <Link
              to="/errors"
              className="px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium"
            >
              Go to Error Intelligence
            </Link>
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Repair Queue */}
          <SurfaceCard className="lg:col-span-4 overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 dark:border-white/12 space-y-2.5">
              <div className="font-display text-sm font-semibold text-slate-900 dark:text-white tabular-nums">
                Repair Queue ({filteredRepairs.length})
              </div>
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'pending', label: 'Pending' },
                    { id: 'verified', label: 'Verified' },
                    { id: 'prs', label: 'Pull Requests' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQueueFilter(tab.id)}
                    className={`px-2.5 py-1 rounded-md border transition-colors whitespace-nowrap ${
                      queueFilter === tab.id
                        ? 'border-blue-500/50 bg-blue-500/10 text-[#263D65] dark:text-[#55D8E5] font-medium'
                        : 'border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredRepairs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No repair proposals match this filter.
              </div>
            ) : (
              <>
                <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                  {pagedRepairs.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => loadRepairDetail(r.id)}
                      className={`w-full text-left px-4 py-3.5 transition-colors ${
                        selected?.id === r.id
                          ? 'bg-blue-50 dark:bg-blue-500/10'
                          : 'hover:bg-slate-50 dark:hover:bg-white/10'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {r.summary}
                        </span>
                        <WorkflowStatusLabel status={r.status} />
                      </div>
                      <div className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                        {r.project_name} · {r.branch_name}
                        {r.pr_number ? ` · PR #${r.pr_number}` : ''}
                      </div>
                    </button>
                  ))}
                </div>
                <Pagination
                  page={queuePage}
                  pageSize={QUEUE_PAGE_SIZE}
                  totalItems={filteredRepairs.length}
                  onPageChange={setQueuePage}
                />
              </>
            )}
          </SurfaceCard>

          {/* Diff & Verification Workspace */}
          <div className="lg:col-span-8 space-y-5">
            {!selected ? (
              <SurfaceCard className="p-12 text-center text-sm text-slate-500 dark:text-slate-400">
                Select a repair proposal from the queue to inspect diffs and sandbox test results.
              </SurfaceCard>
            ) : (
              <>
                <SurfaceCard className="p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                        <span>Branch: {selected.branch_name}</span>
                        {selected.commit_sha && <span>({selected.commit_sha.slice(0, 8)})</span>}
                      </div>
                      <h2 className="mt-1 font-display text-lg font-semibold text-slate-900 dark:text-white">
                        {selected.summary}
                      </h2>
                    </div>
                    <WorkflowStatusLabel status={selected.status} />
                  </div>

                  <div>
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Repair Explanation
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line leading-relaxed">
                      {selected.explanation}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                      <div className="text-slate-500 dark:text-slate-400">Confidence Estimate</div>
                      <div className="mt-1 font-semibold text-slate-900 dark:text-white tabular-nums">
                        {selected.confidence}%
                        <span className="font-normal text-slate-500 dark:text-slate-400 ml-2">
                          {selected.confidence_reason}
                        </span>
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12">
                      <div className="text-slate-500 dark:text-slate-400">Verification Status</div>
                      <div className="mt-1 font-semibold text-slate-900 dark:text-white tabular-nums">
                        {verifications.length === 0
                          ? 'Not yet executed on branch'
                          : `${passedVerifications}/${verifications.length} verification command(s) passed`}
                      </div>
                    </div>
                  </div>

                  {selected.pr_url && (
                    <div className="p-3.5 rounded-lg bg-blue-500/5 border border-blue-500/30 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <GitPullRequest className="h-3.5 w-3.5 text-blue-500" />
                          <span>Pull Request #{selected.pr_number} linked to GitHub</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {selected.branch_name}
                          {selected.commit_sha ? ` · commit ${selected.commit_sha.slice(0, 8)}` : ''}
                        </div>
                      </div>
                      <a
                        href={selected.pr_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg dm-btn-primary text-xs font-medium whitespace-nowrap"
                      >
                        <span>Open on GitHub</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  )}

                  {/* Human Approval Controls */}
                  <div className="pt-3 border-t border-slate-100 dark:border-white/12 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleApproveAndVerify}
                      disabled={busy || selected.status === 'verified' || selected.status === 'pr_created'}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>{busy ? 'Executing...' : 'Approve Repair'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setRejectConfirmOpen(true)}
                      disabled={busy || selected.status === 'rejected'}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-500/40 text-red-600 dark:text-red-400 hover:bg-red-500/10 disabled:opacity-50 text-xs font-medium whitespace-nowrap"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Reject Repair</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleRetry}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-slate-700 dark:text-slate-200 text-xs font-medium hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>Retry Analysis</span>
                    </button>

                    {selected.status === 'verified' && selected.source_type === 'github' && !selected.pr_url && (
                      <button
                        type="button"
                        onClick={handleCreatePR}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium sm:ml-auto whitespace-nowrap"
                      >
                        <GitPullRequest className="h-3.5 w-3.5" />
                        <span>Create Pull Request</span>
                      </button>
                    )}
                  </div>
                </SurfaceCard>

                {/* File Tree + Code Diff / Original vs Proposed */}
                <SurfaceCard className="overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-white/12 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Modified Files ({files.length})
                      </div>
                      {activeFile && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {activeFile.change_reason}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap p-0.5 rounded-lg bg-slate-100 dark:bg-[#172B46]/70 border border-slate-200 dark:border-white/12 text-xs">
                      {(
                        [
                          { id: 'diff', label: 'Unified Diff' },
                          { id: 'split', label: 'Original vs Proposed' },
                          { id: 'original', label: 'Original' },
                          { id: 'proposed', label: 'Proposed' },
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setViewMode(mode.id)}
                          className={`px-2.5 py-1 rounded-md whitespace-nowrap transition-colors ${
                            viewMode === mode.id
                              ? 'bg-white dark:bg-[#172B46]/65 text-slate-900 dark:text-white font-medium shadow-xs'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {files.length === 0 ? (
                    <div className="p-8 text-xs text-slate-500 dark:text-slate-400 text-center">
                      No file patch records attached to this proposal.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 lg:grid-cols-12">
                      {/* File Tree Sidebar */}
                      <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-white/12 bg-slate-50/70 dark:bg-[#090e1a] p-2 space-y-1 max-h-[480px] overflow-y-auto">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Patch File Tree
                        </div>
                        {files.map((file) => {
                          const isActive = activeFile?.id === file.id;
                          return (
                            <button
                              key={file.id}
                              type="button"
                              onClick={() => setActiveFileId(file.id)}
                              className={`w-full text-left px-2.5 py-2 rounded-lg text-xs font-mono flex items-center gap-2 transition-colors ${
                                isActive
                                  ? 'bg-blue-600/15 text-[#263D65] dark:text-[#55D8E5] font-medium'
                                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-white/10'
                              }`}
                            >
                              <FileCode2 className="h-3.5 w-3.5 shrink-0" />
                              <span className="truncate">{file.file_path}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Code Inspector Panel */}
                      <div className="lg:col-span-8 min-w-0">
                        {activeFile && (
                          <>
                            <div className="px-4 py-2 border-b border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#0b101d] flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              <span className="truncate">{activeFile.file_path}</span>
                              <span className="shrink-0 uppercase">{viewMode}</span>
                            </div>

                            {viewMode === 'diff' && (
                              <UnifiedDiffViewer diffText={activeFile.diff_text} filePath={activeFile.file_path} />
                            )}

                            {viewMode === 'split' && (
                              <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800 bg-[#0f1d33]">
                                <div className="min-w-0">
                                  <div className="px-3 py-1.5 text-[11px] font-mono text-red-400 border-b border-slate-800/80">
                                    Original Code
                                  </div>
                                  <CodeViewer
                                    code={activeFile.original_content}
                                    filePath={activeFile.file_path}
                                    maxHeightClass="max-h-[440px]"
                                  />
                                </div>
                                <div className="min-w-0">
                                  <div className="px-3 py-1.5 text-[11px] font-mono text-emerald-400 border-b border-slate-800/80">
                                    Proposed Code
                                  </div>
                                  <CodeViewer
                                    code={activeFile.proposed_content}
                                    filePath={activeFile.file_path}
                                    maxHeightClass="max-h-[440px]"
                                  />
                                </div>
                              </div>
                            )}

                            {viewMode === 'original' && (
                              <CodeViewer
                                code={activeFile.original_content}
                                filePath={activeFile.file_path}
                                maxHeightClass="max-h-[480px]"
                              />
                            )}

                            {viewMode === 'proposed' && (
                              <CodeViewer
                                code={activeFile.proposed_content}
                                filePath={activeFile.file_path}
                                maxHeightClass="max-h-[480px]"
                              />
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </SurfaceCard>

                {/* Verification History */}
                <SurfaceCard className="overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center justify-between">
                    <div className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                      <TerminalSquare className="h-4 w-4 text-blue-500" />
                      <span>Verification History ({verifications.length})</span>
                    </div>
                  </div>
                  {verifications.length === 0 ? (
                    <div className="p-5 text-xs text-slate-500 dark:text-slate-400">
                      Click &ldquo;Approve Repair&rdquo; above to commit this patch onto{' '}
                      <code className="font-mono">{selected.branch_name}</code> and execute sandboxed verification commands.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                      {verifications.map((v) => (
                        <div key={v.id} className="p-4 space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono font-semibold text-slate-900 dark:text-white">
                              $ {v.command}
                            </span>
                            <div className="flex items-center gap-3">
                              <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                Issues: {v.issues_before} → {v.issues_after} · {v.duration_ms} ms
                              </span>
                              <WorkflowStatusLabel status={v.passed ? 'passed' : 'failed'} />
                            </div>
                          </div>
                          {v.notes && <div className="text-slate-500 dark:text-slate-400">{v.notes}</div>}
                          {(v.stdout_redacted || v.stderr_redacted) && (
                            <pre className="p-3 rounded-lg bg-[#0f1d33] border border-white/12 text-slate-300 font-mono text-[11px] overflow-x-auto max-h-48">
                              {v.stdout_redacted || v.stderr_redacted}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </SurfaceCard>
              </>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={rejectConfirmOpen}
        title="Reject this repair proposal?"
        description="This marks the proposed diff as rejected without applying changes to any branch. You can always generate a fresh proposal from the issue later."
        confirmLabel="Reject Repair"
        destructive
        onCancel={() => setRejectConfirmOpen(false)}
        onConfirm={handleReject}
      />
    </div>
  );
}
