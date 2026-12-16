import React, { useEffect, useState } from 'react';
import { Building2, KeyRound, Plus, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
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
  AuditLogRow,
  OrganizationRow,
  Project,
  RepositoryPermissionRow,
  TeamMembershipRow,
} from '../types/deploymind.ts';

export function TeamCollaborationPage() {
  const { pushToast } = useToast();
  const [organizations, setOrganizations] = useState<OrganizationRow[]>([]);
  const [memberships, setMemberships] = useState<TeamMembershipRow[]>([]);
  const [repoPermissions, setRepoPermissions] = useState<RepositoryPermissionRow[]>([]);
  const [recentActivity, setRecentActivity] = useState<AuditLogRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);

  const [orgName, setOrgName] = useState('');
  const [inviteOrgId, setInviteOrgId] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'viewer' | 'engineer' | 'maintainer' | 'admin'>('engineer');

  const [permProjectId, setPermProjectId] = useState('');
  const [permEmail, setPermEmail] = useState('');
  const [permLevel, setPermLevel] = useState<'read' | 'write' | 'approve' | 'admin'>('write');

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError('');
    try {
      const [teamRes, projRes] = await Promise.all([
        apiClient.get<{
          organizations: OrganizationRow[];
          memberships: TeamMembershipRow[];
          repositoryPermissions: RepositoryPermissionRow[];
          recentActivity: AuditLogRow[];
        }>('/team/overview'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setOrganizations(teamRes.data.organizations);
      setMemberships(teamRes.data.memberships);
      setRepoPermissions(teamRes.data.repositoryPermissions);
      setRecentActivity(teamRes.data.recentActivity);
      setProjects(projRes.data.projects);
      if (teamRes.data.organizations.length > 0 && !inviteOrgId) {
        setInviteOrgId(String(teamRes.data.organizations[0].id));
      }
      if (projRes.data.projects.length > 0 && !permProjectId) {
        setPermProjectId(String(projRes.data.projects[0].id));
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

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgName.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiClient.post('/team/organizations', { name: orgName.trim() });
      setOrgName('');
      pushToast({ title: 'Organization Created', variant: 'success' });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteOrgId || !inviteEmail.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiClient.post(`/team/organizations/${inviteOrgId}/members`, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteEmail('');
      pushToast({ title: 'Team Member Updated', variant: 'success' });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGrantRepoPermission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permProjectId || !permEmail.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiClient.post(`/team/projects/${permProjectId}/permissions`, {
        email: permEmail.trim(),
        permission: permLevel,
      });
      setPermEmail('');
      pushToast({ title: 'Repository Permission Granted', variant: 'success' });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeRepoPermission = async (projectId: number, userId: number) => {
    setBusy(true);
    setError('');
    try {
      await apiClient.delete(`/team/projects/${projectId}/permissions/${userId}`);
      pushToast({ title: 'Permission Revoked', variant: 'info' });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Team &amp; Collaboration"
        description="Manage engineering organizations, repository-level role-based permissions (Read, Write, Approve, Admin), and review team activity trails."
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Organizations"
          value={organizations.length}
          detail="Active team spaces"
          icon={<Building2 className="h-4 w-4" />}
        />
        <MetricCard
          label="Team Memberships"
          value={memberships.length}
          detail="Across your organizations"
          icon={<Users className="h-4 w-4" />}
          accentClass="text-violet-500"
        />
        <MetricCard
          label="Repo Access Grants"
          value={repoPermissions.length}
          detail="Project-level RBAC rules"
          icon={<KeyRound className="h-4 w-4" />}
        />
        <MetricCard
          label="Audit Events"
          value={recentActivity.length}
          detail="Recent RBAC & workflow actions"
          icon={<ShieldCheck className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
      </div>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Create Organization */}
            <SurfaceCard className="p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Create Organization
              </h2>
              <form onSubmit={handleCreateOrg} className="space-y-3">
                <input
                  type="text"
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="e.g. Platform Reliability Team"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                />
                <button
                  type="submit"
                  disabled={busy || !orgName.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create Organization</span>
                </button>
              </form>

              <div className="pt-3 border-t border-slate-100 dark:border-white/12 space-y-2 text-xs">
                {organizations.length === 0 ? (
                  <p className="text-slate-500">No organizations created yet.</p>
                ) : (
                  organizations.map((o) => (
                    <div key={o.id} className="flex items-center justify-between gap-2 py-1">
                      <span className="font-semibold text-slate-900 dark:text-white truncate">{o.name}</span>
                      <span className="text-slate-500 capitalize shrink-0">
                        {o.my_role} · {o.member_count} member(s)
                      </span>
                    </div>
                  ))
                )}
              </div>
            </SurfaceCard>

            {/* Invite Member */}
            <SurfaceCard className="p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Add Organization Member
              </h2>
              <form onSubmit={handleInviteMember} className="space-y-3">
                <select
                  value={inviteOrgId}
                  onChange={(e) => setInviteOrgId(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="">Select organization...</option>
                  {organizations.map((o) => (
                    <option key={o.id} value={String(o.id)}>
                      {o.name}
                    </option>
                  ))}
                </select>
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="Registered engineer email"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="viewer">Viewer (Read-only)</option>
                  <option value="engineer">Engineer (Analyze &amp; Stage Repairs)</option>
                  <option value="maintainer">Maintainer (Approve Repairs &amp; Open PRs)</option>
                  <option value="admin">Admin (Full Org Control)</option>
                </select>
                <button
                  type="submit"
                  disabled={busy || !inviteOrgId || !inviteEmail.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Assign Member</span>
                </button>
              </form>
            </SurfaceCard>

            {/* Grant Project Permission */}
            <SurfaceCard className="p-5 space-y-4">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Repository Permission Grant (RBAC)
              </h2>
              <form onSubmit={handleGrantRepoPermission} className="space-y-3">
                <select
                  value={permProjectId}
                  onChange={(e) => setPermProjectId(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="">Select project...</option>
                  {projects.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  type="email"
                  value={permEmail}
                  onChange={(e) => setPermEmail(e.target.value)}
                  placeholder="Collaborator email address"
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                />
                <select
                  value={permLevel}
                  onChange={(e) => setPermLevel(e.target.value as typeof permLevel)}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-slate-50 dark:bg-[#172B46]/70 text-xs text-slate-900 dark:text-slate-100"
                >
                  <option value="read">read (Inspect reports &amp; files)</option>
                  <option value="write">write (Run scans, tests, repair proposals)</option>
                  <option value="approve">approve (Approve repairs &amp; open PRs)</option>
                  <option value="admin">admin (Manage access &amp; delete)</option>
                </select>
                <button
                  type="submit"
                  disabled={busy || !permProjectId || !permEmail.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>Grant Access</span>
                </button>
              </form>
            </SurfaceCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <SurfaceCard className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Repository Collaborators ({repoPermissions.length})
              </div>
              {repoPermissions.length === 0 ? (
                <EmptyState
                  title="No explicit repository grants"
                  description="Assign read, write, approve, or admin permissions to collaborators above."
                />
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#1d2940] text-xs">
                  {repoPermissions.map((rp) => (
                    <div key={rp.id} className="px-5 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white truncate">
                          {rp.user_name} ({rp.user_email})
                        </div>
                        <div className="text-slate-500 truncate">
                          {rp.project_name} · Permission: <span className="font-mono uppercase">{rp.permission}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeRepoPermission(rp.project_id, rp.user_id)}
                        disabled={busy}
                        aria-label={`Revoke access for ${rp.user_email}`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-red-500 hover:bg-red-500/10"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </SurfaceCard>

            <SurfaceCard className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Engineering Audit Stream
              </div>
              {recentActivity.length === 0 ? (
                <div className="p-5 text-xs text-slate-500">No recorded audit events yet.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-80 overflow-y-auto text-xs">
                  {recentActivity.slice(0, 20).map((log) => (
                    <div key={log.id} className="px-5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono font-medium text-slate-900 dark:text-slate-100 truncate">
                          {log.action}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {log.actor_name || 'User'} · {log.resource_type} {log.resource_id ? `#${log.resource_id}` : ''}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">{log.created_at}</span>
                    </div>
                  ))}
                </div>
              )}
            </SurfaceCard>
          </div>
        </>
      )}
    </div>
  );
}
