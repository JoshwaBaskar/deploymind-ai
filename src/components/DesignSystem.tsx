import React from 'react';
import { AlertCircle } from 'lucide-react';
import { HighlightedLine } from './SyntaxHighlighter.tsx';

export function AtmosphericBackdrop({ variant = 'dashboard' }: { variant?: 'hero' | 'dashboard' }) {
  const isHero = variant === 'hero';
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 overflow-hidden z-0 select-none"
    >
      {/* Large Blurred Ambient Gradient Orbs */}
      <div
        className={`absolute -top-36 -left-28 rounded-full blur-3xl dm-orb-float ${
          isHero
            ? 'h-[32rem] w-[32rem] bg-[#36C6C9]/22 dark:bg-[#36C6C9]/26'
            : 'h-[26rem] w-[26rem] bg-[#36C6C9]/14 dark:bg-[#36C6C9]/18'
        }`}
      />
      <div
        className={`absolute top-12 -right-28 rounded-full blur-3xl dm-orb-float-reverse ${
          isHero
            ? 'h-[34rem] w-[34rem] bg-[#9749D5]/20 dark:bg-[#9749D5]/28'
            : 'h-[28rem] w-[28rem] bg-[#9749D5]/12 dark:bg-[#9749D5]/20'
        }`}
      />
      <div
        className={`absolute -bottom-44 left-1/3 rounded-full blur-3xl dm-orb-float ${
          isHero
            ? 'h-[28rem] w-[28rem] bg-[#EC4D9B]/14 dark:bg-[#EC4D9B]/18'
            : 'h-[22rem] w-[22rem] bg-[#55D8E5]/10 dark:bg-[#603B82]/22'
        }`}
      />

      {/* Elegant Geometric Circles & Curved Orbital Arcs */}
      <svg
        className="absolute inset-0 w-full h-full opacity-[0.16] dark:opacity-[0.22]"
        viewBox="0 0 1440 900"
        fill="none"
        preserveAspectRatio="xMidYMid slice"
      >
        <defs>
          <linearGradient id="dmArcGrad1" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#36C6C9" stopOpacity="0.65" />
            <stop offset="55%" stopColor="#55D8E5" stopOpacity="0.25" />
            <stop offset="100%" stopColor="#9749D5" stopOpacity="0.55" />
          </linearGradient>
          <linearGradient id="dmArcGrad2" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#EC4D9B" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#36C6C9" stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <circle cx="1180" cy="180" r="240" stroke="url(#dmArcGrad1)" strokeWidth="1" />
        <circle cx="1180" cy="180" r="340" stroke="url(#dmArcGrad1)" strokeWidth="0.75" strokeDasharray="6 8" />
        <circle cx="200" cy="720" r="220" stroke="url(#dmArcGrad2)" strokeWidth="0.9" />
        <path
          d="M-120 480 C 260 280, 680 620, 1560 320"
          stroke="url(#dmArcGrad1)"
          strokeWidth="1"
        />
      </svg>

      {/* Subtle Grain Texture */}
      <div className="absolute inset-0 dm-grain-overlay opacity-[0.025] dark:opacity-[0.045]" />
    </div>
  );
}

export function SurfaceCard({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={`rounded-xl dm-glass ${className}`}>{children}</div>;
}

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] [text-wrap:balance]">
          {title}
        </h1>
        {description && (
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300/85 max-w-3xl leading-relaxed">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
    </div>
  );
}

export function MetricCard({
  label,
  value,
  detail,
  icon,
  accentClass = 'text-[#263D65] dark:text-[#36C6C9]',
}: {
  label: string;
  value: string | number;
  detail: string;
  icon?: React.ReactNode;
  accentClass?: string;
}) {
  return (
    <SurfaceCard className="p-4 dm-card-hover">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-600 dark:text-slate-300/80 truncate">{label}</span>
        {icon && <span className={`shrink-0 ${accentClass}`}>{icon}</span>}
      </div>
      <div className="mt-2 font-display text-2xl font-semibold tracking-tight text-[#172B46] dark:text-[#F8FAFC] tabular-nums">
        {value}
      </div>
      <div className="mt-1 text-xs text-slate-500 dark:text-slate-300/75 truncate">{detail}</div>
    </SurfaceCard>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <SurfaceCard className="p-10 text-center space-y-3">
      {icon && (
        <div className="mx-auto h-10 w-10 rounded-lg border border-[#263D65]/15 dark:border-white/15 bg-white/70 dark:bg-[#263D65]/45 flex items-center justify-center text-[#263D65] dark:text-[#55D8E5]">
          {icon}
        </div>
      )}
      <h2 className="font-display text-base font-semibold text-[#172B46] dark:text-[#F8FAFC]">{title}</h2>
      <p className="text-xs text-slate-600 dark:text-slate-300/80 max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-2 flex justify-center">{action}</div>}
    </SurfaceCard>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="p-3.5 rounded-xl border border-[#EC4D9B]/45 bg-rose-50/90 dark:bg-[#EC4D9B]/15 backdrop-blur-md text-xs text-rose-800 dark:text-rose-100 flex items-start gap-2.5"
    >
      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-[#EC4D9B]" />
      <span>{message}</span>
    </div>
  );
}

export function SkeletonGrid({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="h-24 rounded-xl dm-glass animate-pulse" />
      ))}
    </div>
  );
}

export function CodeViewer({
  code,
  filePath,
  maxHeightClass = 'max-h-[460px]',
}: {
  code: string;
  filePath?: string;
  maxHeightClass?: string;
}) {
  const lines = code.split('\n');
  return (
    <div
      className={`overflow-auto bg-[#0f1d33] text-[#F8FAFC] font-mono text-xs leading-relaxed ${maxHeightClass}`}
    >
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, idx) => (
            <tr key={idx} className="hover:bg-[#263D65]/40">
              <td className="select-none text-right pr-3 pl-3 py-0.5 text-[11px] text-slate-400/75 tabular-nums w-12 align-top border-r border-white/10">
                {idx + 1}
              </td>
              <td className="pl-3 pr-4 py-0.5 whitespace-pre font-mono">
                <HighlightedLine line={line} filePath={filePath} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  totalItems,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return null;

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(totalItems, page * pageSize);

  return (
    <div className="px-5 py-3 border-t border-[#263D65]/12 dark:border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300/80">
      <div className="tabular-nums">
        Showing <strong className="text-[#172B46] dark:text-[#F8FAFC]">{start}–{end}</strong> of{' '}
        <strong className="text-[#172B46] dark:text-[#F8FAFC]">{totalItems}</strong>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, page - 1))}
          disabled={page <= 1}
          className="px-3 py-1.5 rounded-lg border border-[#263D65]/15 dark:border-white/15 text-[#172B46] dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-40 whitespace-nowrap"
        >
          Previous
        </button>
        <span className="font-mono tabular-nums px-1.5">
          {page} / {totalPages}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          disabled={page >= totalPages}
          className="px-3 py-1.5 rounded-lg border border-[#263D65]/15 dark:border-white/15 text-[#172B46] dark:text-[#F8FAFC] hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-40 whitespace-nowrap"
        >
          Next
        </button>
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  destructive = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  destructive?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 bg-[#0d1a2d]/75 backdrop-blur-sm flex items-center justify-center p-4 animate-page-enter"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md rounded-xl dm-glass-strong p-6 space-y-4">
        <h3 className="font-display text-lg font-semibold text-[#172B46] dark:text-[#F8FAFC]">{title}</h3>
        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{description}</p>
        <div className="flex items-center justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-[#263D65]/15 dark:border-white/15 text-xs font-medium text-[#172B46] dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`px-4 py-2 rounded-lg text-white text-xs font-medium ${
              destructive ? 'bg-[#EC4D9B] hover:brightness-110' : 'dm-btn-primary'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
