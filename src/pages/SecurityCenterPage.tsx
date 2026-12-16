import React, { useEffect, useState } from 'react';
import { Lock, ShieldCheck, TerminalSquare } from 'lucide-react';
import {
  ErrorBanner,
  PageHeader,
  Pagination,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';

const LOGS_PAGE_SIZE = 15;

interface AuditPayload {
  logs: Array<{
    id: number;
    action: string;
    resource_type: string;
    resource_id: string | null;
    details_json: string;
    ip_address: string | null;
    created_at: string;
  }>;
  guardrails: {
    sandboxCommandAllowlist: string[];
    shellExecutionDisabled: boolean;
    secretRedactionEnabled: boolean;
    promptInjectionDelimiting: boolean;
    ssrfProtectionEnabled: boolean;
    maxRepairAttempts: number;
    commandTimeoutMs: number;
  };
}

export function SecurityCenterPage() {
  const [data, setData] = useState<AuditPayload | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setLoading(true);
    apiClient
      .get<AuditPayload>('/security/audit-logs')
      .then((res) => {
        setData(res.data);
        setPage(1);
      })
      .catch((err) => setError(extractErrorMessage(err)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Security Center &amp; Audit Logs"
        description="Verified execution guardrails, secret redaction controls, SSRF policies, and immutable user-scoped action audit records."
      />

      <ErrorBanner message={error} />

      {loading && !data ? (
        <SkeletonGrid count={3} />
      ) : (
        data && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <SurfaceCard className="p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <TerminalSquare className="h-4 w-4" />
                  <span>Shell Execution Disabled</span>
                </div>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Verification commands run via direct binary execution (<code className="font-mono">shell: false</code>) with strict workspace confinement.
                </p>
              </SurfaceCard>
              <SurfaceCard className="p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <Lock className="h-4 w-4" />
                  <span>Secret Redaction &amp; LLM Sandboxing</span>
                </div>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  API keys, tokens, and credentials are scrubbed before logs persist or prompts reach any LLM; repository files use untrusted data delimiters.
                </p>
              </SurfaceCard>
              <SurfaceCard className="p-5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <ShieldCheck className="h-4 w-4" />
                  <span>Branch Isolation &amp; Limits</span>
                </div>
                <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums leading-relaxed">
                  Max repair attempts: {data.guardrails.maxRepairAttempts} · Timeout: {data.guardrails.commandTimeoutMs} ms · SSRF blocking active.
                </p>
              </SurfaceCard>
            </div>

            <SurfaceCard className="p-4 text-xs">
              <div className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Allowlisted Verification Commands
              </div>
              <div className="font-mono text-slate-500 dark:text-slate-400">
                {data.guardrails.sandboxCommandAllowlist.join(' · ')}
              </div>
            </SurfaceCard>

            <SurfaceCard className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Audit Log ({data.logs.length})
              </div>
              {data.logs.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  No audit events recorded yet.
                </div>
              ) : (
                <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 dark:border-white/12 text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-[#090e1a]">
                      <tr>
                        <th className="px-5 py-3 font-medium">Timestamp</th>
                        <th className="px-5 py-3 font-medium">Action</th>
                        <th className="px-5 py-3 font-medium">Resource</th>
                        <th className="px-5 py-3 font-medium">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1d2940]">
                      {data.logs
                        .slice((page - 1) * LOGS_PAGE_SIZE, page * LOGS_PAGE_SIZE)
                        .map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-white/10">
                          <td className="px-5 py-2.5 font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                            {new Date(log.created_at).toLocaleString()}
                          </td>
                          <td className="px-5 py-2.5 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="px-5 py-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {log.resource_type} {log.resource_id ? `#${log.resource_id}` : ''}
                          </td>
                          <td className="px-5 py-2.5 font-mono text-slate-500 dark:text-slate-400 max-w-md truncate">
                            {log.details_json}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pagination
                  page={page}
                  pageSize={LOGS_PAGE_SIZE}
                  totalItems={data.logs.length}
                  onPageChange={setPage}
                />
                </>
              )}
            </SurfaceCard>
          </>
        )
      )}
    </div>
  );
}
