import { db } from '../db/database.ts';
import { validateSafeMonitorUrl } from '../security/guardrails.ts';

export interface ProbeOutcome {
  endpointId: number;
  statusCode: number | null;
  responseMs: number;
  ok: boolean;
  errorMessage: string;
  incidentReport: string;
  recoveryRecommendation: string;
}

export async function probeEndpoint(endpointId: number): Promise<ProbeOutcome> {
  const ep = db
    .prepare('SELECT * FROM monitoring_endpoints WHERE id = ?')
    .get(endpointId) as
    | { id: number; name: string; url: string; timeout_ms: number; user_id: number }
    | undefined;

  if (!ep) {
    throw new Error('Monitoring endpoint not found');
  }

  const timeoutMs = Math.min(Math.max(ep.timeout_ms || 5000, 1000), 15000);
  let statusCode: number | null = null;
  let ok = false;
  let errorMessage = '';
  let incidentReport = '';
  let recoveryRecommendation = '';
  const start = Date.now();

  try {
    const safeUrl = await validateSafeMonitorUrl(ep.url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'User-Agent': 'DeployMind-HealthMonitor/1.0' },
      });
      statusCode = res.status;
      ok = res.status >= 200 && res.status < 400;
      if (!ok) {
        errorMessage = `HTTP ${res.status} ${res.statusText}`;
        incidentReport = `Endpoint "${ep.name}" returned non-healthy status HTTP ${res.status}.`;
        recoveryRecommendation =
          res.status >= 500
            ? 'Inspect application runtime logs for unhandled exceptions, database connection timeouts, or OOM restarts; prepare rollback to previous healthy deployment.'
            : 'Verify routing rules, authentication middleware, or missing health-check endpoint path.';
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : 'Health probe failed';
    ok = false;
    incidentReport = `Health check failed for "${ep.name}": ${errorMessage}`;
    recoveryRecommendation =
      'Confirm DNS resolution, TLS certificate validity, upstream process status, and firewall rules. Do not execute automated production rollbacks without operator confirmation.';
  }

  const responseMs = Date.now() - start;

  db.prepare(
    `INSERT INTO monitoring_results
      (endpoint_id, status_code, response_ms, ok, error_message, incident_report, recovery_recommendation)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(endpointId, statusCode, responseMs, ok ? 1 : 0, errorMessage, incidentReport, recoveryRecommendation);

  // Recompute rolling uptime from last 50 probes
  const stats = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(ok) AS healthy
       FROM (SELECT ok FROM monitoring_results WHERE endpoint_id = ? ORDER BY id DESC LIMIT 50)`
    )
    .get(endpointId) as { total: number; healthy: number | null };

  const uptimePct = stats.total > 0 ? Math.round(((stats.healthy || 0) / stats.total) * 1000) / 10 : 100;

  db.prepare(
    `UPDATE monitoring_endpoints
     SET last_status_code = ?, last_response_ms = ?, last_checked_at = datetime('now'), uptime_pct = ?
     WHERE id = ?`
  ).run(statusCode, responseMs, uptimePct, endpointId);

  if (!ok) {
    db.prepare(
      `INSERT INTO notifications (user_id, title, message, severity, link)
       VALUES (?, ?, ?, 'critical', '/monitoring')`
    ).run(ep.user_id, `Health Alert: ${ep.name}`, incidentReport);
  }

  return {
    endpointId,
    statusCode,
    responseMs,
    ok,
    errorMessage,
    incidentReport,
    recoveryRecommendation,
  };
}
