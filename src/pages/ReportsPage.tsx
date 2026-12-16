import React, { useEffect, useState } from 'react';
import { Download, FileText, FolderGit2, ShieldAlert, Wrench } from 'lucide-react';
import {
  ErrorBanner,
  MetricCard,
  PageHeader,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { DetectedIssue, Project, RepairSuggestion } from '../types/deploymind.ts';

export function ReportsPage() {
  const { pushToast } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [issues, setIssues] = useState<DetectedIssue[]>([]);
  const [repairs, setRepairs] = useState<RepairSuggestion[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      apiClient.get<{ projects: Project[] }>('/projects'),
      apiClient.get<{ issues: DetectedIssue[] }>('/issues'),
      apiClient.get<{ repairs: RepairSuggestion[] }>('/repairs'),
    ])
      .then(([p, i, r]) => {
        setProjects(p.data.projects);
        setIssues(i.data.issues);
        setRepairs(r.data.repairs);
      })
      .catch((err) => setError(extractErrorMessage(err)));
  }, []);

  const exportMarkdown = () => {
    const lines = [
      '# DeployMind AI — Software Reliability Report',
      `Generated: ${new Date().toISOString()}`,
      '',
      `## Projects (${projects.length})`,
      ...projects.map(
        (p) =>
          `- **${p.name}** (${p.source_type}) — Issues: ${p.issue_count ?? 0}, Provider: ${p.deployment_provider || 'N/A'}`
      ),
      '',
      `## Detected Issues (${issues.length})`,
      ...issues.map(
        (i) => `- [${i.severity}] ${i.title} (${i.file_path || 'Config'}) — Status: ${i.repair_status}`
      ),
      '',
      `## Repair Proposals (${repairs.length})`,
      ...repairs.map(
        (r) => `- ${r.summary} on \`${r.branch_name}\` — Status: ${r.status} (${r.confidence}% confidence)`
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `deploymind-report-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ title: 'Markdown Report Exported', variant: 'success' });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reliability &amp; Audit Reports"
        description="Generate downloadable engineering intelligence summaries from analyzed repositories, detected findings, and verified repairs."
        actions={
          <button
            type="button"
            onClick={exportMarkdown}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium shrink-0 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Markdown Report</span>
          </button>
        }
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <MetricCard
          label="Repositories Evaluated"
          value={projects.length}
          detail="Active isolated workspaces"
          icon={<FolderGit2 className="h-4 w-4" />}
        />
        <MetricCard
          label="Total Findings"
          value={issues.length}
          detail="Static + AI diagnostics"
          icon={<ShieldAlert className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="Verified / PR Repairs"
          value={repairs.filter((r) => r.status === 'verified' || r.status === 'pr_created').length}
          detail="Passed sandbox verification"
          icon={<Wrench className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
      </div>

      <SurfaceCard className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
          <FileText className="h-4 w-4 text-blue-500" />
          <span>Report Preview — Latest Findings ({Math.min(issues.length, 15)})</span>
        </div>
        {issues.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            Analyze a project workspace to populate reliability report data.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
            {issues.slice(0, 15).map((issue) => (
              <div key={issue.id} className="px-5 py-3 flex items-center justify-between gap-4 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5">
                    <SeverityLabel severity={issue.severity} />
                    <span className="font-medium text-slate-900 dark:text-white truncate">{issue.title}</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    {issue.project_name} · {issue.file_path || 'Config'}
                  </div>
                </div>
                <WorkflowStatusLabel status={issue.repair_status} />
              </div>
            ))}
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
