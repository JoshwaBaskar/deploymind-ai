import React, { useEffect, useState } from 'react';
import { BookOpen, Copy, Download, Sparkles } from 'lucide-react';
import {
  EmptyState,
  ErrorBanner,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { DocumentationArtifactRow, Project } from '../types/deploymind.ts';

const DOC_TYPES: Array<{ value: DocumentationArtifactRow['doc_type']; label: string }> = [
  { value: 'overview', label: 'Project Overview' },
  { value: 'api', label: 'API Reference' },
  { value: 'setup', label: 'Setup & Environment Guide' },
  { value: 'architecture', label: 'Architecture Summary' },
  { value: 'release_notes', label: 'Verified Release Notes' },
];

export function DocumentationCenterPage() {
  const { pushToast } = useToast();
  const [docs, setDocs] = useState<DocumentationArtifactRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [docType, setDocType] = useState<DocumentationArtifactRow['doc_type']>('overview');
  const [selectedDoc, setSelectedDoc] = useState<DocumentationArtifactRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');

  const loadData = async (preferredId?: number) => {
    setLoading(true);
    setError('');
    try {
      const [docsRes, projRes] = await Promise.all([
        apiClient.get<{ docs: DocumentationArtifactRow[] }>('/docs'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setDocs(docsRes.data.docs);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(projRes.data.projects[0].id));
      }
      if (docsRes.data.docs.length > 0) {
        const target =
          (preferredId && docsRes.data.docs.find((d) => d.id === preferredId)) ||
          (selectedDoc && docsRes.data.docs.find((d) => d.id === selectedDoc.id)) ||
          docsRes.data.docs[0];
        setSelectedDoc(target);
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

  const handleGenerate = async () => {
    if (!selectedProjectId) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiClient.post<{ doc: DocumentationArtifactRow }>(
        `/projects/${selectedProjectId}/docs/generate`,
        { docType }
      );
      pushToast({
        title: 'Documentation Generated',
        message: `Synthesized "${res.data.doc.title}" from verified workspace facts.`,
        variant: 'success',
      });
      await loadData(res.data.doc.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleDownload = (doc: DocumentationArtifactRow) => {
    const blob = new Blob([doc.content_markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${doc.doc_type}-project-${doc.project_id}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Documentation Center"
        description="Synthesize repository-grounded Markdown documentation — Overview, API Reference, Setup Guide, Architecture Summary, and Verified Release Notes."
        actions={
          <>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              aria-label="Select project for documentation"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs text-slate-900 dark:text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value as DocumentationArtifactRow['doc_type'])}
              aria-label="Select document type"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs text-slate-900 dark:text-slate-100"
            >
              {DOC_TYPES.map((dt) => (
                <option key={dt.value} value={dt.value}>
                  {dt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={generating || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{generating ? 'Generating...' : 'Generate Doc'}</span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      {loading ? (
        <SkeletonGrid count={3} />
      ) : docs.length === 0 ? (
        <EmptyState
          icon={<BookOpen className="h-5 w-5" />}
          title="No documentation artifacts yet"
          description="Select a project and document type above to synthesize repository-grounded Markdown docs."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-4 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Generated Artifacts ({docs.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-[560px] overflow-y-auto">
              {docs.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedDoc(d)}
                  className={`w-full text-left px-5 py-3.5 transition-colors ${
                    selectedDoc?.id === d.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">{d.title}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                    {d.project_name} · {d.doc_type.replace('_', ' ')} · {d.provider_used}
                  </div>
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selectedDoc && (
            <SurfaceCard className="lg:col-span-8 overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white truncate">
                    {selectedDoc.title}
                  </h2>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Generated by {selectedDoc.generated_by_agent} ({selectedDoc.provider_used}) · Updated{' '}
                    {selectedDoc.updated_at}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(selectedDoc.content_markdown);
                      pushToast({ title: 'Copied Markdown to clipboard', variant: 'info' });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownload(selectedDoc)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg dm-btn-primary text-xs font-medium"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>Download .md</span>
                  </button>
                </div>
              </div>
              <pre className="p-5 bg-slate-50 dark:bg-[#172B46]/70 text-slate-800 dark:text-slate-200 font-mono text-xs leading-relaxed whitespace-pre-wrap overflow-x-auto max-h-[540px]">
                {selectedDoc.content_markdown}
              </pre>
            </SurfaceCard>
          )}
        </div>
      )}
    </div>
  );
}
