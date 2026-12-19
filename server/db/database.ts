import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dbPath = path.resolve(process.cwd(), process.env.DEPLOYMIND_DB_PATH || './data/deploymind.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const workspaceRoot = path.resolve(
  process.cwd(),
  process.env.DEPLOYMIND_WORKSPACE_DIR || './data/workspaces'
);
fs.mkdirSync(workspaceRoot, { recursive: true });

export const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export function initializeDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'engineer',
      avatar_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS team_memberships (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'engineer',
      invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(organization_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'zip',
      workspace_path TEXT NOT NULL,
      default_branch TEXT NOT NULL DEFAULT 'main',
      status TEXT NOT NULL DEFAULT 'ready',
      languages_json TEXT NOT NULL DEFAULT '[]',
      frameworks_json TEXT NOT NULL DEFAULT '[]',
      package_managers_json TEXT NOT NULL DEFAULT '[]',
      build_commands_json TEXT NOT NULL DEFAULT '[]',
      test_commands_json TEXT NOT NULL DEFAULT '[]',
      folder_summary_json TEXT NOT NULL DEFAULT '{}',
      dependencies_json TEXT NOT NULL DEFAULT '[]',
      github_repo_row_id INTEGER,
      last_analyzed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repository_permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL DEFAULT 'read',
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS github_connections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      github_user_id INTEGER,
      github_username TEXT NOT NULL,
      token_encrypted TEXT NOT NULL,
      scopes TEXT NOT NULL DEFAULT '',
      avatar_url TEXT,
      auth_mode TEXT NOT NULL DEFAULT 'oauth',
      connected_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS github_installations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      connection_id INTEGER REFERENCES github_connections(id) ON DELETE CASCADE,
      installation_id INTEGER NOT NULL,
      account_login TEXT NOT NULL,
      account_type TEXT NOT NULL DEFAULT 'User',
      account_avatar_url TEXT,
      repository_selection TEXT NOT NULL DEFAULT 'selected',
      permissions_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      last_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, installation_id)
    );

    CREATE TABLE IF NOT EXISTS github_repositories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      installation_row_id INTEGER REFERENCES github_installations(id) ON DELETE CASCADE,
      installation_id INTEGER NOT NULL,
      github_repo_id INTEGER NOT NULL,
      full_name TEXT NOT NULL,
      name TEXT NOT NULL,
      owner_login TEXT NOT NULL,
      private INTEGER NOT NULL DEFAULT 0,
      default_branch TEXT NOT NULL DEFAULT 'main',
      html_url TEXT NOT NULL,
      description TEXT DEFAULT '',
      language TEXT DEFAULT '',
      linked_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      last_synced_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, github_repo_id)
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      installation_id INTEGER,
      repo_full_name TEXT,
      status TEXT NOT NULL DEFAULT 'processed',
      payload_summary TEXT DEFAULT '',
      received_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repository_configurations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
      repo_full_name TEXT NOT NULL,
      repo_url TEXT NOT NULL,
      default_branch TEXT NOT NULL DEFAULT 'main',
      installation_id INTEGER,
      webhook_configured INTEGER NOT NULL DEFAULT 0,
      last_commit_sha TEXT,
      last_workflow_status TEXT,
      manifest_summary_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agent_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      current_stage TEXT NOT NULL DEFAULT 'Repository Connected',
      progress INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      error_message TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      plan_json TEXT NOT NULL DEFAULT '[]',
      report_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS agent_executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
      agent_name TEXT NOT NULL,
      stage TEXT NOT NULL,
      status TEXT NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS detected_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      issue_code TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      finding_certainty TEXT NOT NULL DEFAULT 'confirmed',
      file_path TEXT,
      line_number INTEGER,
      error_message TEXT NOT NULL,
      root_cause TEXT NOT NULL DEFAULT '',
      ai_explanation TEXT NOT NULL DEFAULT '',
      suggested_solution TEXT NOT NULL DEFAULT '',
      confidence INTEGER NOT NULL DEFAULT 0,
      repair_status TEXT NOT NULL DEFAULT 'open',
      verification_status TEXT NOT NULL DEFAULT 'pending',
      code_snippet TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS code_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      file_path TEXT NOT NULL,
      line_number INTEGER,
      rule_id TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      recommendation TEXT NOT NULL,
      code_snippet TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS generated_tests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      issue_id INTEGER REFERENCES detected_issues(id) ON DELETE SET NULL,
      target_file TEXT NOT NULL,
      test_file_path TEXT NOT NULL,
      test_framework TEXT NOT NULL,
      test_type TEXT NOT NULL DEFAULT 'unit',
      test_code TEXT NOT NULL,
      edge_cases_json TEXT NOT NULL DEFAULT '[]',
      provider_used TEXT NOT NULL DEFAULT 'deterministic-rules',
      status TEXT NOT NULL DEFAULT 'generated',
      execution_output TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS dependency_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      package_name TEXT NOT NULL,
      current_version TEXT NOT NULL,
      source_file TEXT NOT NULL,
      risk_level TEXT NOT NULL DEFAULT 'None',
      advisory_id TEXT DEFAULT '',
      issue_summary TEXT NOT NULL DEFAULT '',
      upgrade_recommendation TEXT NOT NULL DEFAULT '',
      upgrade_risk TEXT NOT NULL DEFAULT 'Low',
      is_outdated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS architecture_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      summary TEXT NOT NULL,
      modules_json TEXT NOT NULL DEFAULT '[]',
      api_endpoints_json TEXT NOT NULL DEFAULT '[]',
      coupling_findings_json TEXT NOT NULL DEFAULT '[]',
      scalability_risks_json TEXT NOT NULL DEFAULT '[]',
      spof_findings_json TEXT NOT NULL DEFAULT '[]',
      recommendations_json TEXT NOT NULL DEFAULT '[]',
      mermaid_diagram TEXT NOT NULL DEFAULT '',
      analyzed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS release_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      release_ref TEXT NOT NULL DEFAULT 'HEAD',
      risk_score INTEGER NOT NULL DEFAULT 0,
      risk_level TEXT NOT NULL DEFAULT 'Low',
      factors_json TEXT NOT NULL DEFAULT '[]',
      recommendation TEXT NOT NULL,
      verification_required INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repair_suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issue_id INTEGER NOT NULL REFERENCES detected_issues(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      branch_name TEXT NOT NULL,
      commit_sha TEXT,
      pr_number INTEGER,
      pr_url TEXT,
      summary TEXT NOT NULL,
      explanation TEXT NOT NULL,
      confidence INTEGER NOT NULL DEFAULT 0,
      confidence_reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      approved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repair_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repair_id INTEGER NOT NULL REFERENCES repair_suggestions(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      original_content TEXT NOT NULL,
      proposed_content TEXT NOT NULL,
      diff_text TEXT NOT NULL,
      change_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS verification_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repair_id INTEGER NOT NULL REFERENCES repair_suggestions(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      command TEXT NOT NULL,
      exit_code INTEGER NOT NULL,
      passed INTEGER NOT NULL DEFAULT 0,
      stdout_redacted TEXT NOT NULL DEFAULT '',
      stderr_redacted TEXT NOT NULL DEFAULT '',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      issues_before INTEGER NOT NULL DEFAULT 0,
      issues_after INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS deployment_configurations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      detected_providers_json TEXT NOT NULL DEFAULT '[]',
      config_files_json TEXT NOT NULL DEFAULT '[]',
      build_command TEXT DEFAULT '',
      output_directory TEXT DEFAULT '',
      runtime_info TEXT DEFAULT '',
      required_env_vars_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      readiness_score INTEGER NOT NULL DEFAULT 0,
      ambiguity_notes TEXT DEFAULT '',
      analyzed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS deployment_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deployment_config_id INTEGER NOT NULL REFERENCES deployment_configurations(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      check_name TEXT NOT NULL,
      category TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      recommendation TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS monitoring_endpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      interval_sec INTEGER NOT NULL DEFAULT 60,
      timeout_ms INTEGER NOT NULL DEFAULT 5000,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_status_code INTEGER,
      last_response_ms INTEGER,
      last_checked_at TEXT,
      uptime_pct REAL NOT NULL DEFAULT 100.0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS monitoring_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint_id INTEGER NOT NULL REFERENCES monitoring_endpoints(id) ON DELETE CASCADE,
      status_code INTEGER,
      response_ms INTEGER NOT NULL DEFAULT 0,
      ok INTEGER NOT NULL DEFAULT 0,
      error_message TEXT DEFAULT '',
      incident_report TEXT DEFAULT '',
      recovery_recommendation TEXT DEFAULT '',
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      endpoint_id INTEGER REFERENCES monitoring_endpoints(id) ON DELETE SET NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'High',
      status TEXT NOT NULL DEFAULT 'open',
      root_cause TEXT NOT NULL DEFAULT '',
      correlated_signals_json TEXT NOT NULL DEFAULT '[]',
      recovery_steps_json TEXT NOT NULL DEFAULT '[]',
      log_excerpt TEXT DEFAULT '',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS documentation_artifacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id INTEGER REFERENCES agent_tasks(id) ON DELETE SET NULL,
      doc_type TEXT NOT NULL,
      title TEXT NOT NULL,
      content_markdown TEXT NOT NULL,
      generated_by_agent TEXT NOT NULL DEFAULT 'Engineering Documentation Agent',
      provider_used TEXT NOT NULL DEFAULT 'deterministic-rules',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, doc_type)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'info',
      read INTEGER NOT NULL DEFAULT 0,
      link TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS llm_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'ollama',
      ollama_base_url TEXT NOT NULL DEFAULT 'http://localhost:11434',
      ollama_model TEXT NOT NULL DEFAULT 'qwen2.5-coder:7b',
      gemini_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS oauth_states (
      state TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      mode TEXT NOT NULL DEFAULT 'oauth',
      nonce_hash TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
    CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(organization_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);
    CREATE INDEX IF NOT EXISTS idx_team_org_user ON team_memberships(organization_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_repo_perm_proj_user ON repository_permissions(project_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_gh_install_user ON github_installations(user_id);
    CREATE INDEX IF NOT EXISTS idx_gh_install_id ON github_installations(installation_id);
    CREATE INDEX IF NOT EXISTS idx_gh_repos_user ON github_repositories(user_id);
    CREATE INDEX IF NOT EXISTS idx_gh_repos_inst ON github_repositories(installation_id);
    CREATE INDEX IF NOT EXISTS idx_webhook_delivery ON webhook_deliveries(delivery_id);
    CREATE INDEX IF NOT EXISTS idx_issues_project ON detected_issues(project_id);
    CREATE INDEX IF NOT EXISTS idx_issues_task ON detected_issues(task_id);
    CREATE INDEX IF NOT EXISTS idx_issues_status ON detected_issues(repair_status);
    CREATE INDEX IF NOT EXISTS idx_reviews_project ON code_reviews(project_id);
    CREATE INDEX IF NOT EXISTS idx_tests_project ON generated_tests(project_id);
    CREATE INDEX IF NOT EXISTS idx_deps_project ON dependency_analyses(project_id);
    CREATE INDEX IF NOT EXISTS idx_release_project ON release_assessments(project_id);
    CREATE INDEX IF NOT EXISTS idx_repairs_project ON repair_suggestions(project_id);
    CREATE INDEX IF NOT EXISTS idx_repairs_issue ON repair_suggestions(issue_id);
    CREATE INDEX IF NOT EXISTS idx_verif_repair ON verification_results(repair_id);
    CREATE INDEX IF NOT EXISTS idx_verif_project ON verification_results(project_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_project ON agent_tasks(project_id);
    CREATE INDEX IF NOT EXISTS idx_exec_task ON agent_executions(task_id);
    CREATE INDEX IF NOT EXISTS idx_monitoring_ep_user ON monitoring_endpoints(user_id);
    CREATE INDEX IF NOT EXISTS idx_monitor_results_ep ON monitoring_results(endpoint_id);
    CREATE INDEX IF NOT EXISTS idx_incidents_user ON incidents(user_id);
    CREATE INDEX IF NOT EXISTS idx_incidents_project ON incidents(project_id);
    CREATE INDEX IF NOT EXISTS idx_docs_project ON documentation_artifacts(project_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read);
    CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id);
  `);

  const addColumnSafe = (table: string, columnName: string, colDef: string) => {
    const existingCols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!existingCols.some((c) => c.name === columnName)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnName} ${colDef};`);
    }
  };
  addColumnSafe('projects', 'github_repo_row_id', 'INTEGER');
  addColumnSafe('projects', 'organization_id', 'INTEGER');
  addColumnSafe('github_connections', 'github_user_id', 'INTEGER');
  addColumnSafe('github_connections', 'auth_mode', "TEXT NOT NULL DEFAULT 'oauth'");
  addColumnSafe('repository_configurations', 'installation_id', 'INTEGER');
  addColumnSafe('agent_tasks', 'plan_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnSafe('agent_tasks', 'report_json', "TEXT NOT NULL DEFAULT '{}'");
  addColumnSafe('detected_issues', 'finding_certainty', "TEXT NOT NULL DEFAULT 'confirmed'");
  try {
    db.exec(`UPDATE llm_settings SET gemini_model = 'gemini-2.5-flash' WHERE gemini_model = 'gemini-4-hydrogen';`);
  } catch {
    // Ignore if table not present
  }
}

export function closeDatabaseSafely(): void {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Ignore WAL checkpoint errors on shutdown
  }
  try {
    db.close();
  } catch {
    // Ignore already closed DB
  }
}
