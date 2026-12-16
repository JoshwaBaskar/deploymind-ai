import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCheck } from 'lucide-react';
import { EmptyState, ErrorBanner, PageHeader, SurfaceCard } from '../components/DesignSystem.tsx';
import { SeverityLabel, WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { NotificationItem } from '../types/deploymind.ts';

export function NotificationsPage() {
  const navigate = useNavigate();
  const { pushToast } = useToast();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get<{ notifications: NotificationItem[] }>('/notifications');
      setItems(res.data.notifications);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const markRead = async (item: NotificationItem) => {
    try {
      await apiClient.post(`/notifications/${item.id}/read`);
      setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, read: 1 } : n)));
      if (item.link) navigate(item.link);
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const markAllRead = async () => {
    try {
      await apiClient.post('/notifications/read-all');
      setItems((prev) => prev.map((n) => ({ ...n, read: 1 })));
      pushToast({ title: 'All notifications marked as read', variant: 'success' });
    } catch (err) {
      setError(extractErrorMessage(err));
    }
  };

  const visible = items.filter((n) => (filter === 'unread' ? n.read === 0 : true));
  const unreadCount = items.filter((n) => n.read === 0).length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description="Alerts from repository analysis pipelines, failed GitHub Actions workflows, and production endpoint health probes."
        actions={
          unreadCount > 0 ? (
            <button
              type="button"
              onClick={markAllRead}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              <span>Mark All Read ({unreadCount})</span>
            </button>
          ) : null
        }
      />

      <ErrorBanner message={error} />

      <div className="flex items-center gap-1 p-1 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 w-fit text-xs">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
            filter === 'all'
              ? 'bg-blue-600 text-white'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          All ({items.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('unread')}
          className={`px-3 py-1.5 rounded-md font-medium transition-colors ${
            filter === 'unread'
              ? 'bg-blue-600 text-white'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          Unread ({unreadCount})
        </button>
      </div>

      {loading ? (
        <SurfaceCard className="p-8 text-xs text-slate-500">Loading notifications...</SurfaceCard>
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<Bell className="h-5 w-5" />}
          title="No notifications in this view"
          description="Events from repository analysis, webhook workflow failures, and monitoring incidents will appear here."
        />
      ) : (
        <SurfaceCard className="overflow-hidden divide-y divide-slate-100 dark:divide-[#1d2940]">
          {visible.map((item) => (
            <div
              key={item.id}
              className={`px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                item.read === 0 ? 'bg-blue-50/40 dark:bg-blue-950/15' : ''
              }`}
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <SeverityLabel severity={item.severity || 'Informational'} />
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">{item.title}</span>
                  <WorkflowStatusLabel status={item.read === 0 ? 'pending' : 'completed'} />
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">{item.message}</p>
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">{item.created_at}</div>
              </div>
              <button
                type="button"
                onClick={() => markRead(item)}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/12 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 shrink-0"
              >
                {item.link ? 'Open & Mark Read' : 'Mark Read'}
              </button>
            </div>
          ))}
        </SurfaceCard>
      )}
    </div>
  );
}
