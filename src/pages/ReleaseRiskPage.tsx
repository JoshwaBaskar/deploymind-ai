import React, { useEffect, useState } from 'react';
import { Gauge, Play, ShieldAlert, ShieldCheck } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { SeverityLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { Project, ReleaseAssessmentRow, ReleaseRiskFactor } from '../types/deploymind.ts';

function parseFactors(raw: string): ReleaseRiskFactor[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function ReleaseRiskPage() {
  const { pushToast } = useToast();
  const [assessments, setAssessments] = useState<ReleaseAssessmentRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [releaseRef, setReleaseRef] = useState('');
  const [selected, setSelected] = useState<ReleaseAssessmentRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [assessing, setAssessing] = useState(false);
  const [error, setError] = useState('');

  const loadData = async (preferredId?: number) => {
    setLoading(true);
    setError('');
    try {
      const [riskRes, projRes] = await Promise.all([
        apiClient.get<{ assessments: ReleaseAssessmentRow[] }>('/release-risk'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setAssessments(riskRes.data.assessments);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(projRes.data.projects[0].id));
      }
      if (riskRes.data.assessments.length > 0) {
        const target =
          (preferredId && riskRes.data.assessments.find((a) => a.id === preferredId)) ||
          (selected && riskRes.data.assessments.find((a) => a.id === selected.id)) ||
          riskRes.data.assessments[0];
        setSelected(target);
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

  const handleAssess = async () => {
    if (!selectedProjectId) return;
    setAssessing(true);
    setError('');
    try {
      const res = await apiClient.post<{ assessment: ReleaseAssessmentRow }>(
        `/projects/${selectedProjectId}/release-risk/assess`,
        { releaseRef: releaseRef.trim() || undefined }
      );
      pushToast({
        title: 'Release Risk Evaluated',
        message: `Score ${res.data.assessment.risk_score}/100 (${res.data.assessment.risk_level}).`,
        variant: res.data.assessment.risk_score >= 45 ? 'info' : 'success',
      });
      await loadData(res.data.assessment.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAssessing(false);
    }
  };

  const factors = selected ? parseFactors(selected.factors_json) : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Release Risk Dashboard"
        description="Explainable evidence-weighted release readiness scoring derived from unresolved issues, security advisories, test execution results, code review findings, and build configuration changes."
        actions={
          <>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              aria-label="Select project for release risk"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs text-slate-900 dark:text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={releaseRef}
              onChange={(e) => setReleaseRef(e.target.value)}
              placeholder="Branch or tag (optional)"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs font-mono text-slate-900 dark:text-slate-100 w-44"
            />
            <button
              type="button"
              onClick={handleAssess}
              disabled={assessing || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{assessing ? 'Evaluating...' : 'Assess Release Risk'}</span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      {loading ? (
        <SkeletonGrid count={3} />
      ) : assessments.length === 0 ? (
        <EmptyState
          icon={<Gauge className="h-5 w-5" />}
          title="No release assessments recorded yet"
          description="Select a project above and run Assess Release Risk to generate an explainable release readiness breakdown."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-4 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Assessment History ({assessments.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-[520px] overflow-y-auto">
              {assessments.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setSelected(a)}
                  className={`w-full text-left px-5 py-3.5 flex items-center justify-between gap-2 transition-colors ${
                    selected?.id === a.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {a.project_name || `Project #${a.project_id}`}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      Ref: {a.release_ref} · {a.risk_level}
                    </div>
                  </div>
                  <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white shrink-0">
                    {a.risk_score}/100
                  </span>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selected && (
            <div className="lg:col-span-8 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <MetricCard
                  label="Risk Score"
                  value={`${selected.risk_score}/100`}
                  detail={`Level: ${selected.risk_level}`}
                  icon={<Gauge className="h-4 w-4" />}
                  accentClass={
                    selected.risk_score >= 70
                      ? 'text-red-500'
                      : selected.risk_score >= 45
                      ? 'text-amber-500'
                      : 'text-emerald-500'
                  }
                />
                <MetricCard
                  label="Verification Gate"
                  value={selected.verification_required ? 'Required' : 'Standard'}
                  detail={selected.verification_required ? 'Human sign-off required' : 'Passed baseline checks'}
                  icon={selected.verification_required ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                  accentClass={selected.verification_required ? 'text-amber-500' : 'text-emerald-500'}
                />
                <MetricCard
                  label="Contributing Factors"
                  value={factors.length}
                  detail={`Target ref: ${selected.release_ref}`}
                  icon={<ShieldCheck className="h-4 w-4" />}
                />
              </div>

              <SurfaceCard className="p-5 space-y-4">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Release Recommendation
                  </h2>
                  <p className="mt-1.5 text-xs text-slate-700 dark:text-slate-200 leading-relaxed">
                    {selected.recommendation}
                  </p>
                </div>

                <div className="border-t border-slate-100 dark:border-white/12 pt-4 space-y-3">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Explainable Evidence Breakdown
                  </div>
                  {factors.length === 0 ? (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      Zero risk penalties recorded across static, dependency, test, and configuration gates.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                      {factors.map((f, idx) => (
                        <div key={idx} className="py-3 flex items-start justify-between gap-4 text-xs">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <SeverityLabel severity={f.points >= 18 ? 'High' : f.points >= 10 ? 'Medium' : 'Low'} />
                              <span className="font-semibold text-slate-900 dark:text-white">{f.factor}</span>
                            </div>
                            <div className="mt-1 text-slate-500 dark:text-slate-400">{f.evidence}</div>
                          </div>
                          <span className="font-mono text-xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                            +{f.points} pts
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </SurfaceCard>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
