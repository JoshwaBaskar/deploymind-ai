import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Package, RefreshCw, ShieldAlert } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { DependencyAnalysisRow, Project } from '../types/deploymind.ts';

const PAGE_SIZE = 15;

export function DependenciesPage() {
  const { pushToast } = useToast();
  const [dependencies, setDependencies] = useState<DependencyAnalysisRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [riskFilter, setRiskFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const [depRes, projRes] = await Promise.all([
        apiClient.get<{ dependencies: DependencyAnalysisRow[] }>('/dependencies'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setDependencies(depRes.data.dependencies);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(projRes.data.projects[0].id));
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

  const handleAnalyze = async () => {
    if (!selectedProjectId) return;
    setScanning(true);
    setError('');
    try {
      const res = await apiClient.post<{ summary: string }>(
        `/projects/${selectedProjectId}/dependencies/analyze`
      );
      pushToast({
        title: 'Dependency Audit Complete',
        message: res.data.summary,
        variant: 'success',
      });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setScanning(false);
    }
  };

  const filtered = useMemo(() => {
    return dependencies.filter((d) => {
      if (riskFilter === 'VULNERABLE') return d.risk_level !== 'None';
      if (riskFilter === 'ALL') return true;
      return d.risk_level === riskFilter;
    });
  }, [dependencies, riskFilter]);

  useEffect(() => {
    setPage(1);
  }, [riskFilter]);

  const paged = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, page]);

  const flagged = dependencies.filter((d) => d.risk_level !== 'None');
  const criticalHigh = dependencies.filter((d) => d.risk_level === 'Critical' || d.risk_level === 'High');

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dependency Intelligence"
        description="Inspect package manifests and lockfiles for unpinned versions, bundled security advisories, and upgrade risk — without executing unsafe automatic package upgrades."
        actions={
          <>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              aria-label="Select project for dependency audit"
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
              onClick={handleAnalyze}
              disabled={scanning || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{scanning ? 'Auditing...' : 'Audit Dependencies'}</span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Tracked Packages"
          value={dependencies.length}
          detail="npm & Python manifests"
          icon={<Package className="h-4 w-4" />}
        />
        <MetricCard
          label="Flagged Risks"
          value={flagged.length}
          detail="Advisories or unpinned specs"
          icon={<AlertTriangle className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
        <MetricCard
          label="Critical & High"
          value={criticalHigh.length}
          detail="Priority upgrade review"
          icon={<ShieldAlert className="h-4 w-4" />}
          accentClass="text-red-500"
        />
        <MetricCard
          label="Outdated Specs"
          value={dependencies.filter((d) => d.is_outdated === 1).length}
          detail="Below minimum patched version"
          icon={<Package className="h-4 w-4" />}
        />
      </div>

      <SurfaceCard className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500 dark:text-slate-400">
          Advisories are matched against the bundled CVE/GHSA security index and manifest version ranges.
        </div>
        <select
          value={riskFilter}
          onChange={(e) => setRiskFilter(e.target.value)}
          aria-label="Filter by dependency risk"
          className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
        >
          <option value="ALL">All Packages ({dependencies.length})</option>
          <option value="VULNERABLE">Flagged Only ({flagged.length})</option>
          <option value="Critical">Critical</option>
          <option value="High">High</option>
          <option value="Medium">Medium</option>
        </select>
      </SurfaceCard>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Package className="h-5 w-5" />}
          title="No dependency records found"
          description="Select a project above and run Audit Dependencies to inspect package manifests."
        />
      ) : (
        <SurfaceCard className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#090e1a]">
                <tr>
                  <th className="py-3 px-4 font-medium">Risk</th>
                  <th className="py-3 px-4 font-medium">Package</th>
                  <th className="py-3 px-4 font-medium">Version</th>
                  <th className="py-3 px-4 font-medium">Project</th>
                  <th className="py-3 px-4 font-medium">Advisory / Summary</th>
                  <th className="py-3 px-4 font-medium">Upgrade Guidance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                {paged.map((dep) => (
                  <tr key={dep.id} className="hover:bg-slate-50 dark:hover:bg-white/10/50">
                    <td className="py-3 px-4 whitespace-nowrap">
                      {dep.risk_level === 'None' ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">Clean</span>
                      ) : (
                        <SeverityLabel severity={dep.risk_level} />
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap">
                      {dep.package_name}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {dep.current_version} · {dep.source_file}
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {dep.project_name || `Project #${dep.project_id}`}
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 max-w-sm">
                      {dep.advisory_id && (
                        <div className="font-mono text-[11px] text-amber-600 dark:text-amber-400">{dep.advisory_id}</div>
                      )}
                      <div>{dep.issue_summary}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-600 dark:text-slate-300 max-w-sm">
                      <div>{dep.upgrade_recommendation}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">Upgrade risk: {dep.upgrade_risk}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={PAGE_SIZE} totalItems={filtered.length} onPageChange={setPage} />
        </SurfaceCard>
      )}
    </div>
  );
}
