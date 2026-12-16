import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderGit2, Layers, Play, Plus, Trash2, Upload } from 'lucide-react';
import {
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { Project } from '../types/deploymind.ts';

function parseJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function ProjectsPage() {
  const { pushToast } = useToast();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Upload ZIP form state
  const [showUpload, setShowUpload] = useState(false);
  const [zipName, setZipName] = useState('');
  const [zipDesc, setZipDesc] = useState('');
  const [zipFile, setZipFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Quick snippet project creation
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newFilename, setNewFilename] = useState('app.py');
  const [newCode, setNewCode] = useState(
    'import subprocess\n\ndef check_host(host):\n    return subprocess.run(["echo", host], shell=True, capture_output=True, text=True).stdout\n'
  );

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null);
  const [analyzingId, setAnalyzingId] = useState<number | null>(null);

  const loadProjects = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ projects: Project[] }>('/projects');
      setProjects(res.data.projects);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProjects();
  }, []);

  const handleZipUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!zipFile) return;
    setUploading(true);
    setError('');
    try {
      const form = new FormData();
      form.append('name', zipName || zipFile.name.replace(/\.zip$/i, ''));
      form.append('description', zipDesc || 'Uploaded ZIP archive');
      form.append('archive', zipFile);
      await apiClient.post('/projects/upload-zip', form);
      setShowUpload(false);
      setZipName('');
      setZipDesc('');
      setZipFile(null);
      pushToast({ title: 'ZIP Workspace Created & Analyzed', variant: 'success' });
      await loadProjects();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleCreateInline = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploading(true);
    setError('');
    try {
      await apiClient.post('/projects', {
        name: newName,
        description: 'Created from source snippet',
        files: [{ path: newFilename, content: newCode }],
      });
      setShowCreate(false);
      setNewName('');
      pushToast({ title: 'Project Created & Analyzed', variant: 'success' });
      await loadProjects();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  const handleAnalyze = async (id: number) => {
    setAnalyzingId(id);
    setError('');
    try {
      await apiClient.post(`/projects/${id}/analyze`);
      pushToast({ title: 'Analysis Completed', variant: 'success' });
      await loadProjects();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiClient.delete(`/projects/${deleteTarget.id}`);
      pushToast({ title: `Deleted ${deleteTarget.name}`, variant: 'info' });
      setDeleteTarget(null);
      await loadProjects();
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const handleSeedSamples = async () => {
    setUploading(true);
    try {
      await apiClient.post('/projects/seed-samples');
      pushToast({ title: 'Sample Demonstration Repositories Loaded', variant: 'success' });
      await loadProjects();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Projects"
        description="Upload ZIP repositories, create isolated code workspaces, or inspect synchronized GitHub imports."
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                setShowUpload((v) => !v);
                setShowCreate(false);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload ZIP</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowCreate((v) => !v);
                setShowUpload(false);
              }}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Code Project</span>
            </button>
            <Link
              to="/repositories"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
            >
              <FolderGit2 className="h-3.5 w-3.5" />
              <span>GitHub Repositories</span>
            </Link>
          </>
        }
      />

      <ErrorBanner message={error} />

      {showUpload && (
        <SurfaceCard className="p-5">
          <form onSubmit={handleZipUpload} className="space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Upload Repository ZIP Archive
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Project Name
                </label>
                <input
                  type="text"
                  value={zipName}
                  onChange={(e) => setZipName(e.target.value)}
                  placeholder="e.g. billing-api-service"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  ZIP Archive (.zip, max 25MB)
                </label>
                <input
                  type="file"
                  accept=".zip"
                  required
                  onChange={(e) => setZipFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-slate-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:bg-blue-600 file:text-white file:text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Description
              </label>
              <input
                type="text"
                value={zipDesc}
                onChange={(e) => setZipDesc(e.target.value)}
                placeholder="Optional summary of service or repository"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={uploading || !zipFile}
                className="px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
              >
                {uploading ? 'Extracting & Analyzing...' : 'Upload & Analyze'}
              </button>
              <button
                type="button"
                onClick={() => setShowUpload(false)}
                className="px-4 py-2 rounded-lg text-xs text-slate-500 hover:text-slate-300"
              >
                Cancel
              </button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {showCreate && (
        <SurfaceCard className="p-5">
          <form onSubmit={handleCreateInline} className="space-y-4">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Create Project from Source File
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Project Name
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. diagnostics-service"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Entry Filename
                </label>
                <input
                  type="text"
                  required
                  value={newFilename}
                  onChange={(e) => setNewFilename(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                Initial Source Content
              </label>
              <textarea
                rows={5}
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                className="w-full p-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={uploading}
                className="px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
              >
                {uploading ? 'Creating & Analyzing...' : 'Create & Run Analysis'}
              </button>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-lg text-xs text-slate-500 hover:text-slate-300"
              >
                Cancel
              </button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {loading ? (
        <SkeletonGrid count={4} />
      ) : projects.length === 0 ? (
        <EmptyState
          icon={<Layers className="h-5 w-5" />}
          title="No projects in workspace yet"
          description="Upload a ZIP archive, connect a GitHub repository, or provision sample demonstration repositories to inspect DeployMind workflows."
          action={
            <button
              type="button"
              onClick={handleSeedSamples}
              disabled={uploading}
              className="px-4 py-2 rounded-lg dm-btn-primary text-xs font-medium"
            >
              Load Sample Demonstration Repositories
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((p) => {
            const langs = parseJsonArray(p.languages_json);
            const frameworks = parseJsonArray(p.frameworks_json);
            return (
              <SurfaceCard key={p.id} className="p-5 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        to={`/projects/${p.id}`}
                        className="font-display text-base font-semibold text-slate-900 dark:text-white hover:text-blue-500 transition-colors"
                      >
                        {p.name}
                      </Link>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="capitalize">
                          {p.source_type === 'sample' ? 'Sample Demo' : p.source_type}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{langs.join(', ') || 'Pending scan'}</span>
                        {frameworks.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{frameworks.join(', ')}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <WorkflowStatusLabel status={p.status} />
                  </div>

                  {p.description && (
                    <p className="mt-3 text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{p.description}</p>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-white/12 flex items-center justify-between gap-3 text-xs">
                  <div className="text-slate-500 dark:text-slate-400 tabular-nums truncate">
                    <span>{p.issue_count ?? 0} issues</span>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span>{p.deployment_provider || 'Target pending'}</span>
                    {p.deployment_readiness !== null && p.deployment_readiness !== undefined && (
                      <>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>Readiness {p.deployment_readiness}/100</span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleAnalyze(p.id)}
                      disabled={analyzingId === p.id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-50 whitespace-nowrap"
                    >
                      <Play className="h-3 w-3" />
                      <span>{analyzingId === p.id ? 'Analyzing...' : 'Analyze'}</span>
                    </button>
                    <Link
                      to={`/projects/${p.id}`}
                      className="px-2.5 py-1.5 rounded-md bg-slate-900 text-white dark:bg-[#172238] hover:bg-slate-700 dark:hover:bg-[#1f2e4d] text-xs font-medium whitespace-nowrap"
                    >
                      Details
                    </Link>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(p)}
                      aria-label={`Delete ${p.name}`}
                      className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </SurfaceCard>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete project workspace?"
        description={`This permanently removes ${deleteTarget?.name || ''}, its isolated workspace files, detected issues, and repair history.`}
        confirmLabel="Confirm Delete"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
      />
    </div>
  );
}
