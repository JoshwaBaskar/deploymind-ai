import React, { useEffect, useState } from 'react';
import { Copy, Layers, Network, RefreshCw, Server, Waypoints } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type {
  ApiEndpointExtract,
  ArchitectureModule,
  ArchitectureReportRow,
  Project,
} from '../types/deploymind.ts';

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function ArchitectureExplorerPage() {
  const { pushToast } = useToast();
  const [reports, setReports] = useState<ArchitectureReportRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<ArchitectureReportRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [showMermaidRaw, setShowMermaidRaw] = useState(false);
  const [error, setError] = useState('');

  const loadData = async (preferredProjectId?: number) => {
    setLoading(true);
    setError('');
    try {
      const [archRes, projRes] = await Promise.all([
        apiClient.get<{ reports: ArchitectureReportRow[] }>('/architecture'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setReports(archRes.data.reports);
      setProjects(projRes.data.projects);
      if (archRes.data.reports.length > 0) {
        const target =
          (preferredProjectId && archRes.data.reports.find((r) => r.project_id === preferredProjectId)) ||
          (selected && archRes.data.reports.find((r) => r.project_id === selected.project_id)) ||
          archRes.data.reports[0];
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

  const handleAnalyzeProject = async (projectId: number) => {
    setAnalyzing(true);
    setError('');
    try {
      const res = await apiClient.post<{ report: ArchitectureReportRow }>(
        `/projects/${projectId}/architecture/analyze`
      );
      pushToast({
        title: 'Architecture Graph Updated',
        message: 'Rebuilt module dependency graph and API surface map.',
        variant: 'success',
      });
      await loadData(res.data.report.project_id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const modules = parseJson<ArchitectureModule[]>(selected?.modules_json, []);
  const endpoints = parseJson<ApiEndpointExtract[]>(selected?.api_endpoints_json, []);
  const coupling = parseJson<string[]>(selected?.coupling_findings_json, []);
  const scalability = parseJson<string[]>(selected?.scalability_risks_json, []);
  const spofs = parseJson<string[]>(selected?.spof_findings_json, []);
  const recommendations = parseJson<string[]>(selected?.recommendations_json, []);

  // Build interactive SVG coordinates for top connected modules
  const topNodes = modules.slice(0, 12);
  const nodeIndex = new Map(topNodes.map((m, i) => [m.path, i]));
  const svgEdges: Array<{ fromIdx: number; toIdx: number }> = [];
  for (let i = 0; i < topNodes.length; i++) {
    for (const imp of topNodes[i].imports) {
      const j = nodeIndex.get(imp);
      if (j !== undefined && i !== j) {
        svgEdges.push({ fromIdx: i, toIdx: j });
      }
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Architecture Explorer"
        description="Inspect statically extracted module import graphs, coupling hotspots, single points of failure, scalability bottlenecks, and HTTP API endpoints."
        actions={
          selected && (
            <button
              type="button"
              onClick={() => handleAnalyzeProject(selected.project_id)}
              disabled={analyzing}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${analyzing ? 'animate-spin' : ''}`} />
              <span>{analyzing ? 'Mapping...' : 'Re-scan Architecture'}</span>
            </button>
          )
        }
      />

      <ErrorBanner message={error} />

      {loading ? (
        <SkeletonGrid count={3} />
      ) : reports.length === 0 ? (
        <EmptyState
          icon={<Network className="h-5 w-5" />}
          title="No architecture maps generated yet"
          description="Run full analysis on a project or trigger a scan for an existing project below."
          action={
            projects[0] && (
              <button
                type="button"
                onClick={() => handleAnalyzeProject(projects[0].id)}
                className="px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium"
              >
                Analyze {projects[0].name}
              </button>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-3 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Repositories ({reports.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940]">
              {reports.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelected(r)}
                  className={`w-full text-left px-4 py-3 text-xs transition-colors ${
                    selected?.id === r.id
                      ? 'bg-blue-50 dark:bg-blue-500/10 font-semibold text-[#263D65] dark:text-[#55D8E5]'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="truncate">{r.project_name || `Project #${r.project_id}`}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {parseJson<ArchitectureModule[]>(r.modules_json, []).length} modules ·{' '}
                    {parseJson<ApiEndpointExtract[]>(r.api_endpoints_json, []).length} routes
                  </div>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selected && (
            <div className="lg:col-span-9 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <MetricCard
                  label="Source Modules"
                  value={modules.length}
                  detail="Parsed import units"
                  icon={<Layers className="h-4 w-4" />}
                />
                <MetricCard
                  label="Extracted Endpoints"
                  value={endpoints.length}
                  detail="Express / FastAPI / Flask routes"
                  icon={<Waypoints className="h-4 w-4" />}
                  accentClass="text-violet-500"
                />
                <MetricCard
                  label="Coupling Warnings"
                  value={coupling.length}
                  detail="High fan-in/out or cycles"
                  icon={<Network className="h-4 w-4" />}
                  accentClass={coupling.length > 0 ? 'text-amber-500' : 'text-emerald-500'}
                />
                <MetricCard
                  label="SPOF &amp; Scale Risks"
                  value={spofs.length + scalability.length}
                  detail="Single-node or state constraints"
                  icon={<Server className="h-4 w-4" />}
                  accentClass={spofs.length > 0 ? 'text-amber-500' : 'text-emerald-500'}
                />
              </div>

              <SurfaceCard className="p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                      Module Dependency Topology
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{selected.summary}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowMermaidRaw((s) => !s)}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
                    >
                      {showMermaidRaw ? 'View Visual Graph' : 'View Mermaid Source'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(selected.mermaid_diagram);
                        pushToast({ title: 'Copied Mermaid diagram', variant: 'info' });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Mermaid</span>
                    </button>
                  </div>
                </div>

                {showMermaidRaw ? (
                  <pre className="p-4 rounded-lg bg-[#0f1d33] border border-white/12 text-slate-200 font-mono text-xs overflow-x-auto">
                    {selected.mermaid_diagram}
                  </pre>
                ) : (
                  <div className="rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 p-4 overflow-x-auto">
                    {topNodes.length === 0 ? (
                      <div className="text-xs text-slate-500 py-8 text-center">No code modules mapped.</div>
                    ) : (
                      <svg viewBox="0 0 760 280" className="w-full min-w-[560px] h-64">
                        <defs>
                          <marker
                            id="arch-arrow"
                            viewBox="0 0 10 10"
                            refX="9"
                            refY="5"
                            markerWidth="6"
                            markerHeight="6"
                            orient="auto-start-reverse"
                          >
                            <path d="M 0 0 L 10 5 L 0 10 z" fill="#3b82f6" />
                          </marker>
                        </defs>
                        {svgEdges.map((edge, idx) => {
                          const x1 = 90 + (edge.fromIdx % 4) * 185;
                          const y1 = 44 + Math.floor(edge.fromIdx / 4) * 92;
                          const x2 = 90 + (edge.toIdx % 4) * 185;
                          const y2 = 44 + Math.floor(edge.toIdx / 4) * 92;
                          return (
                            <line
                              key={idx}
                              x1={x1}
                              y1={y1}
                              x2={x2}
                              y2={y2}
                              stroke="#3b82f6"
                              strokeOpacity="0.45"
                              strokeWidth="1.5"
                              markerEnd="url(#arch-arrow)"
                            />
                          );
                        })}
                        {topNodes.map((node, idx) => {
                          const x = 18 + (idx % 4) * 185;
                          const y = 20 + Math.floor(idx / 4) * 92;
                          const label = node.path.split('/').pop() || node.path;
                          return (
                            <g key={node.path} transform={`translate(${x}, ${y})`}>
                              <rect
                                width="155"
                                height="48"
                                rx="8"
                                className="fill-white dark:fill-[#0d1322] stroke-slate-300 dark:stroke-[#2b3c5e]"
                                strokeWidth="1.2"
                              />
                              <text
                                x="10"
                                y="21"
                                className="fill-slate-900 dark:fill-slate-100 text-[11px] font-mono font-semibold"
                              >
                                {label.slice(0, 20)}
                              </text>
                              <text x="10" y="37" className="fill-slate-500 dark:fill-slate-400 text-[10px]">
                                in:{node.importedByCount} · out:{node.imports.length} · {node.lineCount}L
                              </text>
                            </g>
                          );
                        })}
                      </svg>
                    )}
                  </div>
                )}
              </SurfaceCard>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <SurfaceCard className="p-5 space-y-3 text-xs">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Architectural Findings &amp; Recommendations
                  </h3>
                  {[...coupling, ...spofs, ...scalability].length === 0 ? (
                    <p className="text-slate-500">No high-coupling or SPOF issues flagged.</p>
                  ) : (
                    <ul className="space-y-2 text-slate-700 dark:text-slate-300 list-disc pl-4">
                      {[...coupling, ...spofs, ...scalability].map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  )}
                  {recommendations.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 dark:border-white/12">
                      <div className="font-semibold text-[#263D65] dark:text-[#55D8E5] mb-1">Recommendations</div>
                      <ul className="space-y-1.5 text-slate-600 dark:text-slate-300 list-disc pl-4">
                        {recommendations.map((rec, i) => (
                          <li key={i}>{rec}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </SurfaceCard>

                <SurfaceCard className="p-5 space-y-3 text-xs">
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Extracted API Routes ({endpoints.length})
                  </h3>
                  {endpoints.length === 0 ? (
                    <p className="text-slate-500">No Express, FastAPI, or Flask HTTP routes detected in source files.</p>
                  ) : (
                    <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1d2940]">
                      {endpoints.map((ep, i) => (
                        <div key={i} className="py-2 flex items-center justify-between gap-2">
                          <div className="font-mono text-slate-900 dark:text-slate-100 truncate">
                            <span className="font-semibold text-[#263D65] dark:text-[#55D8E5] mr-2">{ep.method}</span>
                            {ep.routePath}
                          </div>
                          <span className="font-mono text-[11px] text-slate-500 shrink-0">
                            {ep.filePath}:{ep.lineNumber}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </SurfaceCard>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
