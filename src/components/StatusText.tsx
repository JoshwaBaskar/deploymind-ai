import React from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  Info,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

export function SeverityLabel({ severity }: { severity: string }) {
  const norm = severity.toLowerCase();
  if (norm === 'critical') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-[#EC4D9B] whitespace-nowrap">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        <span>Critical</span>
      </span>
    );
  }
  if (norm === 'high') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-[#D9E99B] whitespace-nowrap">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>High</span>
      </span>
    );
  }
  if (norm === 'medium') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#263D65] dark:text-[#55D8E5] whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Medium</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
      <Info className="h-3.5 w-3.5 shrink-0" />
      <span>{severity}</span>
    </span>
  );
}

export function WorkflowStatusLabel({ status }: { status: string }) {
  const norm = status.toLowerCase();
  if (
    [
      'verified',
      'repaired',
      'passed',
      'completed',
      'pr_created',
      'pass',
      'analyzed',
      'healthy',
      'active',
      'ready',
      'resolved',
      'mitigated',
    ].includes(norm)
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-[#36C6C9] whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span className="capitalize">{status.replace('_', ' ')}</span>
      </span>
    );
  }
  if (['rejected', 'failed', 'fail', 'error', 'down', 'disconnected'].includes(norm)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-[#EC4D9B] whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span className="capitalize">{status.replace('_', ' ')}</span>
      </span>
    );
  }
  if (
    ['warn', 'proposed', 'running', 'pending', 'degraded', 'suspended', 'queued', 'open', 'investigating'].includes(
      norm
    )
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-[#D9E99B] whitespace-nowrap">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        <span className="capitalize">{status.replace('_', ' ')}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
      <Activity className="h-3.5 w-3.5 shrink-0" />
      <span className="capitalize">{status.replace('_', ' ')}</span>
    </span>
  );
}

export function MonitorHealthLabel({
  statusCode,
  responseMs,
  lastCheckedAt,
}: {
  statusCode: number | null;
  responseMs: number | null;
  lastCheckedAt: string | null;
}) {
  if (!lastCheckedAt || statusCode === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-300 whitespace-nowrap">
        <HelpCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Unknown</span>
      </span>
    );
  }
  if (statusCode >= 500 || statusCode === 0) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-[#EC4D9B] whitespace-nowrap">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Down</span>
      </span>
    );
  }
  if (statusCode >= 400 || (responseMs !== null && responseMs > 1500)) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-[#D9E99B] whitespace-nowrap">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>Degraded</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-[#36C6C9] whitespace-nowrap">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      <span>Healthy</span>
    </span>
  );
}
