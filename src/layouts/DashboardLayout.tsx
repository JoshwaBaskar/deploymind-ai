import React, { useEffect, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Bell,
  BookOpen,
  Bot,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FileBarChart2,
  FileCode2,
  FlaskConical,
  FolderGit2,
  Gauge,
  GitBranch,
  GitPullRequest,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Moon,
  Network,
  Package,
  Rocket,
  Search,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { AtmosphericBackdrop } from '../components/DesignSystem.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { apiClient } from '../services/api.ts';
import type { NotificationItem, Project } from '../types/deploymind.ts';

interface NavGroup {
  group: string;
  items: Array<{ to: string; label: string; icon: React.ComponentType<{ className?: string }> }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    group: 'Workspace',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard },
      { to: '/projects', label: 'Projects', icon: FolderGit2 },
      { to: '/github', label: 'GitHub Connections', icon: Link2 },
      { to: '/repositories', label: 'My Repositories', icon: GitBranch },
    ],
  },
  {
    group: 'Code & Quality',
    items: [
      { to: '/agent', label: 'Agent Control Center', icon: Bot },
      { to: '/code-review', label: 'AI Code Review', icon: FileCode2 },
      { to: '/errors', label: 'Bug & Log Debugger', icon: AlertTriangle },
      { to: '/repairs', label: 'Code Repairs', icon: GitPullRequest },
      { to: '/testing', label: 'Testing & Sandbox', icon: FlaskConical },
    ],
  },
  {
    group: 'Security & Architecture',
    items: [
      { to: '/security', label: 'Security Center', icon: ShieldCheck },
      { to: '/dependencies', label: 'Dependencies', icon: Package },
      { to: '/architecture', label: 'Architecture', icon: Network },
    ],
  },
  {
    group: 'Delivery & Reliability',
    items: [
      { to: '/pipelines', label: 'CI/CD Pipelines', icon: Activity },
      { to: '/deployments', label: 'Deployments', icon: Rocket },
      { to: '/release-risk', label: 'Release Risk', icon: Gauge },
      { to: '/monitoring', label: 'Monitoring', icon: Activity },
      { to: '/incidents', label: 'Incidents', icon: AlertOctagon },
    ],
  },
  {
    group: 'Platform & Team',
    items: [
      { to: '/docs', label: 'Documentation', icon: BookOpen },
      { to: '/team', label: 'Team & RBAC', icon: Users },
      { to: '/reports', label: 'Reports', icon: FileBarChart2 },
      { to: '/notifications', label: 'Notifications', icon: Bell },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

const FLAT_NAV = NAV_GROUPS.flatMap((g) => g.items.map((item) => ({ ...item, group: g.group })));

export function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, theme, toggleTheme, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{
    projects: Array<{ id: number; name: string }>;
    issues: Array<{ id: number; title: string; severity: string }>;
    repairs: Array<{ id: number; summary: string; branch_name: string }>;
  } | null>(null);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [agentSummary, setAgentSummary] = useState<{
    activeCount: number;
    providerLabel: string;
  }>({ activeCount: 0, providerLabel: 'Deterministic' });
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    let active = true;
    async function loadChromeData() {
      try {
        const [notifRes, statusRes, projRes] = await Promise.all([
          apiClient.get<{ notifications: NotificationItem[] }>('/notifications'),
          apiClient.get<{
            activeTasks: unknown[];
            llmHealth: { activeProvider: string };
          }>('/agent/status'),
          apiClient.get<{ projects: Project[] }>('/projects'),
        ]);
        if (!active) return;
        setNotifications(notifRes.data.notifications);
        setAgentSummary({
          activeCount: statusRes.data.activeTasks.length,
          providerLabel: statusRes.data.llmHealth.activeProvider,
        });
        setProjects(projRes.data.projects);
      } catch {
        // Non-blocking header telemetry fetch
      }
    }
    loadChromeData();
    const timer = window.setInterval(loadChromeData, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [location.pathname]);

  useEffect(() => {
    const match = location.pathname.match(/^\/projects\/(\d+)/);
    if (match) {
      setSelectedWorkspaceId(match[1]);
    }
  }, [location.pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNotifOpen(false);
        setProfileOpen(false);
        setSearchResults(null);
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    const handle = window.setTimeout(async () => {
      try {
        const res = await apiClient.get('/search', { params: { q } });
        setSearchResults(res.data);
      } catch {
        setSearchResults(null);
      }
    }, 200);
    return () => window.clearTimeout(handle);
  }, [searchQuery]);

  const unreadCount = notifications.filter((n) => n.read === 0).length;

  const markNotifRead = async (id: number, link?: string) => {
    try {
      await apiClient.post(`/notifications/${id}/read`);
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: 1 } : n)));
    } catch {
      // ignore
    }
    setNotifOpen(false);
    if (link) navigate(link);
  };

  const activeNav = FLAT_NAV.find((item) =>
    item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to)
  );
  const breadcrumbGroup = activeNav?.group || 'Workspace';
  const breadcrumbLabel =
    activeNav?.label ||
    (location.pathname.startsWith('/repositories/') ? 'Repository Detail' : 'Workspace');

  const handleWorkspaceSwitch = (val: string) => {
    setSelectedWorkspaceId(val);
    if (val) {
      navigate(`/projects/${val}`);
    } else {
      navigate('/projects');
    }
    setSidebarOpen(false);
  };

  return (
    <div className="relative min-h-screen flex dm-dashboard-canvas text-[#172B46] dark:text-[#F8FAFC]">
      <AtmosphericBackdrop variant="dashboard" />

      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#0d1a2d]/70 backdrop-blur-xs lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Collapsible Glass Sidebar Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 shrink-0 border-r dm-glass-nav flex flex-col transition-all duration-200 lg:static lg:translate-x-0 ${
          collapsed ? 'lg:w-[72px]' : 'w-64'
        } ${sidebarOpen ? 'translate-x-0 w-64' : '-translate-x-full lg:translate-x-0'}`}
      >
        {/* Brand Header */}
        <div className="h-16 px-4 flex items-center justify-between border-b border-[#263D65]/12 dark:border-white/10 shrink-0">
          <Link
            to="/"
            className="flex items-center gap-2.5 min-w-0 whitespace-nowrap"
            title="DeployMind AI"
          >
            <span className="h-8 w-8 rounded-lg bg-gradient-to-br from-[#36C6C9] via-[#263D65] to-[#9749D5] flex items-center justify-center text-[#F8FAFC] text-xs font-bold shrink-0 shadow-[0_4px_14px_rgba(54,198,201,0.32)]">
              DM
            </span>
            {!collapsed && (
              <span className="font-display text-sm font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] truncate">
                DeployMind AI
              </span>
            )}
          </Link>

          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden lg:inline-flex p-1.5 rounded-md text-slate-500 dark:text-slate-300/75 hover:text-[#172B46] dark:hover:text-[#F8FAFC] hover:bg-slate-200/60 dark:hover:bg-white/10 transition-colors"
          >
            {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1.5 rounded-md text-slate-500 hover:text-[#172B46] dark:text-slate-300 dark:hover:text-white"
            aria-label="Close navigation"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Workspace / Project Switcher */}
        {!collapsed && (
          <div className="px-3 py-3 border-b border-[#263D65]/12 dark:border-white/10">
            <label htmlFor="workspace-switcher" className="sr-only">
              Active Workspace
            </label>
            <select
              id="workspace-switcher"
              value={selectedWorkspaceId}
              onChange={(e) => handleWorkspaceSwitch(e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/80 dark:bg-[#172B46]/80 text-xs font-medium text-[#172B46] dark:text-[#F8FAFC] focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/45"
            >
              <option value="">All Workspaces ({projects.length})</option>
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Grouped Navigation */}
        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4" aria-label="Primary Sidebar">
          {NAV_GROUPS.map((section) => (
            <div key={section.group}>
              {!collapsed && (
                <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#55D8E5]/70 tracking-wide">
                  {section.group}
                </div>
              )}
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/'}
                      onClick={() => setSidebarOpen(false)}
                      title={collapsed ? item.label : undefined}
                      className={({ isActive }) =>
                        `flex items-center ${
                          collapsed ? 'justify-center px-2' : 'gap-2.5 px-2.5'
                        } py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap ${
                          isActive
                            ? 'bg-gradient-to-r from-[#36C6C9]/20 to-[#9749D5]/18 text-[#172B46] dark:text-[#55D8E5] border border-[#36C6C9]/30'
                            : 'text-slate-600 hover:text-[#172B46] hover:bg-white/70 dark:text-slate-300/80 dark:hover:text-[#F8FAFC] dark:hover:bg-white/8'
                        }`
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                      {!collapsed && item.to === '/notifications' && unreadCount > 0 && (
                        <span className="ml-auto text-[11px] font-mono text-[#263D65] dark:text-[#55D8E5] tabular-nums">
                          {unreadCount}
                        </span>
                      )}
                    </NavLink>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom User Profile Block */}
        <div className="p-3 border-t border-[#263D65]/12 dark:border-white/10">
          <div className={`flex items-center ${collapsed ? 'justify-center' : 'justify-between gap-2'}`}>
            <Link
              to="/settings"
              className="flex items-center gap-2.5 min-w-0 hover:opacity-90"
              title={user?.name || 'Profile'}
            >
              {!avatarFailed ? (
                <img
                  src="/src/assets/images/avatar_engineer_1797316644825.jpg"
                  alt={user?.name || 'Engineer'}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="h-8 w-8 rounded-lg object-cover shrink-0 border border-[#263D65]/15 dark:border-white/15"
                />
              ) : (
                <span className="h-8 w-8 rounded-lg bg-gradient-to-br from-[#36C6C9] to-[#9749D5] text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {user?.name?.[0]?.toUpperCase() || 'E'}
                </span>
              )}
              {!collapsed && (
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#172B46] dark:text-[#F8FAFC] truncate">{user?.name}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-300/75 truncate capitalize">
                    {user?.role || 'Engineer'}
                  </div>
                </div>
              )}
            </Link>
            {!collapsed && (
              <button
                type="button"
                onClick={logout}
                aria-label="Sign out"
                title="Sign out"
                className="p-1.5 rounded-md text-slate-500 dark:text-slate-300/75 hover:text-[#EC4D9B] hover:bg-[#EC4D9B]/10 transition-colors shrink-0"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 min-w-0 flex flex-col">
        <header className="h-16 px-4 sm:px-6 border-b dm-glass-nav flex items-center justify-between gap-4 sticky top-0 z-30">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-[#263D65]/15 dark:border-white/15 text-[#172B46] dark:text-[#F8FAFC]"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs min-w-0">
              <span className="hidden sm:inline text-slate-500 dark:text-slate-300/70 whitespace-nowrap">
                {breadcrumbGroup}
              </span>
              <ChevronRight className="hidden sm:inline h-3.5 w-3.5 text-slate-400 shrink-0" />
              <span className="font-display font-semibold text-[#172B46] dark:text-[#F8FAFC] truncate">
                {breadcrumbLabel}
              </span>
            </nav>
          </div>

          {/* Global Search */}
          <div className="relative flex-1 max-w-md hidden md:block">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search projects, issues, or repair branches..."
              className="w-full h-9 pl-9 pr-3 text-xs rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/80 dark:bg-[#172B46]/70 text-[#172B46] dark:text-[#F8FAFC] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#36C6C9]/45"
            />
            {searchResults && (
              <div className="absolute left-0 right-0 mt-1.5 rounded-xl dm-glass-strong p-2 z-50 max-h-80 overflow-y-auto text-xs">
                {searchResults.projects.length === 0 &&
                searchResults.issues.length === 0 &&
                searchResults.repairs.length === 0 ? (
                  <div className="px-3 py-2 text-slate-500 dark:text-slate-300">No matching records found.</div>
                ) : (
                  <>
                    {searchResults.projects.map((p) => (
                      <button
                        key={`p-${p.id}`}
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setSearchResults(null);
                          navigate(`/projects/${p.id}`);
                        }}
                        className="w-full text-left px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2"
                      >
                        <span className="truncate font-medium">{p.name}</span>
                        <span className="text-slate-400 shrink-0">Project</span>
                      </button>
                    ))}
                    {searchResults.issues.map((i) => (
                      <button
                        key={`i-${i.id}`}
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setSearchResults(null);
                          navigate(`/errors?issueId=${i.id}`);
                        }}
                        className="w-full text-left px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{i.title}</span>
                        <span className="text-slate-400 shrink-0">{i.severity}</span>
                      </button>
                    ))}
                    {searchResults.repairs.map((r) => (
                      <button
                        key={`r-${r.id}`}
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          setSearchResults(null);
                          navigate(`/repairs?repairId=${r.id}`);
                        }}
                        className="w-full text-left px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-white/10 flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{r.summary}</span>
                        <span className="font-mono text-slate-400 shrink-0">{r.branch_name}</span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Controls: Agent Status, Theme, Notifications, Profile */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/agent')}
              title={`Active AI provider: ${agentSummary.providerLabel}`}
              className={`hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                agentSummary.activeCount > 0
                  ? 'border-[#36C6C9]/45 bg-[#36C6C9]/15 text-[#172B46] dark:text-[#55D8E5]'
                  : 'border-[#263D65]/15 dark:border-white/15 bg-white/60 dark:bg-white/5 text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10'
              }`}
            >
              <Bot className={`h-3.5 w-3.5 text-[#36C6C9] ${agentSummary.activeCount > 0 ? 'animate-pulse' : ''}`} />
              <span className="tabular-nums">
                {agentSummary.activeCount > 0
                  ? `Running (${agentSummary.activeCount})`
                  : `${agentSummary.providerLabel}`}
              </span>
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Toggle theme"
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              className="p-2 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/60 dark:bg-white/5 text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10 transition-colors"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4 text-[#D9E99B]" /> : <Moon className="h-4 w-4" />}
            </button>

            {/* Notification Center Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setNotifOpen((o) => !o);
                  setProfileOpen(false);
                }}
                aria-label="Notifications"
                aria-expanded={notifOpen}
                className="relative p-2 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/60 dark:bg-white/5 text-[#172B46] dark:text-slate-200 hover:bg-white dark:hover:bg-white/10 transition-colors"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-[#36C6C9] text-[#172B46] text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-xl dm-glass-strong z-50 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#263D65]/12 dark:border-white/12 flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#172B46] dark:text-[#F8FAFC]">Notifications</span>
                    <Link
                      to="/notifications"
                      onClick={() => setNotifOpen(false)}
                      className="text-xs text-[#263D65] dark:text-[#55D8E5] hover:underline"
                    >
                      View all ({unreadCount} unread)
                    </Link>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-[#263D65]/10 dark:divide-white/10">
                    {notifications.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 dark:text-slate-300">No notifications yet.</div>
                    ) : (
                      notifications.slice(0, 8).map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => markNotifRead(n.id, n.link)}
                          className={`w-full text-left px-4 py-3 hover:bg-slate-100/70 dark:hover:bg-white/8 transition-colors ${
                            n.read === 0 ? 'bg-[#36C6C9]/10 dark:bg-[#36C6C9]/12' : ''
                          }`}
                        >
                          <div className="text-xs font-medium text-[#172B46] dark:text-[#F8FAFC]">{n.title}</div>
                          <div className="text-xs text-slate-600 dark:text-slate-300/80 mt-0.5 line-clamp-2">
                            {n.message}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* User Profile Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileOpen((o) => !o);
                  setNotifOpen(false);
                }}
                aria-expanded={profileOpen}
                aria-label="Account menu"
                className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/60 dark:bg-white/5 hover:bg-white dark:hover:bg-white/10 transition-colors"
              >
                {!avatarFailed ? (
                  <img
                    src="/src/assets/images/avatar_engineer_1797316644825.jpg"
                    alt={user?.name || 'Engineer'}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="h-7 w-7 rounded-md object-cover shrink-0"
                  />
                ) : (
                  <span className="h-7 w-7 rounded-md bg-gradient-to-br from-[#36C6C9] to-[#9749D5] text-white text-xs font-semibold flex items-center justify-center">
                    {user?.name?.[0]?.toUpperCase() || 'E'}
                  </span>
                )}
                <span className="hidden sm:inline text-xs font-medium text-[#172B46] dark:text-[#F8FAFC] max-w-[110px] truncate">
                  {user?.name}
                </span>
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-56 rounded-xl dm-glass-strong z-50 p-2">
                  <div className="px-3 py-2 border-b border-[#263D65]/12 dark:border-white/12">
                    <div className="text-xs font-semibold text-[#172B46] dark:text-[#F8FAFC] truncate">
                      {user?.name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-300/75 truncate">{user?.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      navigate('/github');
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-[#172B46] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 rounded-lg mt-1"
                  >
                    GitHub Connections
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      navigate('/settings');
                    }}
                    className="w-full text-left px-3 py-2 text-xs text-[#172B46] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 rounded-lg"
                  >
                    AI &amp; Theme Settings
                  </button>
                  <button
                    type="button"
                    onClick={logout}
                    className="w-full text-left px-3 py-2 text-xs text-rose-600 dark:text-[#EC4D9B] hover:bg-slate-100 dark:hover:bg-white/10 rounded-lg flex items-center gap-2"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    <span>Sign out</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto animate-page-enter">
          {children}
        </main>
      </div>
    </div>
  );
}
