export interface User {
  id: number;
  email: string;
  name: string;
  role: string;
  avatar_url: string | null;
  created_at: string;
}

export interface Project {
  id: number;
  user_id: number;
  name: string;
  description: string;
  source_type: 'zip' | 'github' | 'sample' | 'local';
  workspace_path: string;
  default_branch: string;
  status: string;
  languages_json: string;
  frameworks_json: string;
  package_managers_json: string;
  build_commands_json: string;
  test_commands_json: string;
  folder_summary_json: string;
  dependencies_json: string;
  last_analyzed_at: string | null;
  created_at: string;
  updated_at: string;
  issue_count?: number;
  repaired_count?: number;
  deployment_readiness?: number | null;
  deployment_provider?: string | null;
}

export interface DetectedIssue {
  id: number;
  project_id: number;
  project_name?: string;
  task_id: number | null;
  issue_code: string;
  title: string;
  category: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Informational';
  file_path: string | null;
  line_number: number | null;
  error_message: string;
  root_cause: string;
  ai_explanation: string;
  suggested_solution: string;
  confidence: number;
  repair_status: 'open' | 'proposed' | 'repaired';
  verification_status: 'pending' | 'passed' | 'failed';
  code_snippet: string;
  created_at: string;
}

export interface RepairSuggestion {
  id: number;
  issue_id: number;
  project_id: number;
  project_name?: string;
  issue_title?: string;
  issue_severity?: string;
  source_type?: string;
  branch_name: string;
  commit_sha: string | null;
  pr_number: number | null;
  pr_url: string | null;
  summary: string;
  explanation: string;
  confidence: number;
  confidence_reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'verified' | 'pr_created';
  created_at: string;
}

export interface RepairFile {
  id: number;
  repair_id: number;
  file_path: string;
  original_content: string;
  proposed_content: string;
  diff_text: string;
  change_reason: string;
}

export interface VerificationResult {
  id: number;
  repair_id: number;
  command: string;
  exit_code: number;
  passed: number;
  stdout_redacted: string;
  stderr_redacted: string;
  duration_ms: number;
  issues_before: number;
  issues_after: number;
  notes: string;
  created_at: string;
}

export interface AgentTask {
  id: number;
  project_id: number;
  project_name?: string;
  task_type: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  current_stage: string;
  progress: number;
  started_at: string;
  completed_at: string | null;
  error_message: string | null;
}

export interface AgentExecution {
  id: number;
  task_id: number;
  agent_name: string;
  stage: string;
  status: string;
  summary: string;
  details_json: string;
  duration_ms: number;
  created_at: string;
}

export interface DeploymentConfig {
  id: number;
  project_id: number;
  project_name?: string;
  provider: string;
  detected_providers_json: string;
  config_files_json: string;
  build_command: string;
  output_directory: string;
  runtime_info: string;
  required_env_vars_json: string;
  warnings_json: string;
  readiness_score: number;
  ambiguity_notes: string;
  analyzed_at: string;
}

export interface DeploymentCheck {
  id: number;
  check_name: string;
  category: string;
  status: 'pass' | 'warn' | 'fail';
  message: string;
  recommendation: string;
}

export interface MonitoringEndpoint {
  id: number;
  project_id: number | null;
  project_name?: string;
  name: string;
  url: string;
  interval_sec: number;
  timeout_ms: number;
  enabled: number;
  last_status_code: number | null;
  last_response_ms: number | null;
  last_checked_at: string | null;
  uptime_pct: number;
}

export interface MonitoringResult {
  id: number;
  endpoint_id: number;
  status_code: number | null;
  response_ms: number;
  ok: number;
  error_message: string;
  incident_report: string;
  recovery_recommendation: string;
  checked_at: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  message: string;
  severity: string;
  read: number;
  link: string;
  created_at: string;
}

export interface GitHubConfigStatus {
  oauthConfigured: boolean;
  appAuthConfigured: boolean;
  webhookConfigured: boolean;
  appSlug: string;
  missingVars: string[];
}

export interface GitHubConnectionSummary {
  id: number;
  github_user_id: number | null;
  github_username: string;
  scopes: string;
  avatar_url: string;
  auth_mode: string;
  connected_at: string;
  updated_at: string;
}

export interface GitHubInstallationRecord {
  id: number;
  user_id: number;
  installation_id: number;
  account_login: string;
  account_type: string;
  account_avatar_url: string;
  repository_selection: string;
  permissions_json: string;
  status: string;
  repo_count: number;
  last_synced_at: string | null;
  created_at: string;
}

export interface GitHubRepositoryRecord {
  id: number;
  user_id: number;
  installation_row_id: number | null;
  installation_id: number;
  github_repo_id: number;
  full_name: string;
  name: string;
  owner_login: string;
  private: number;
  default_branch: string;
  html_url: string;
  description: string;
  language: string;
  linked_project_id: number | null;
  project_status?: string | null;
  last_analyzed_at?: string | null;
  issue_count?: number;
  last_synced_at: string;
}

export interface GitHubBranchInfo {
  name: string;
  commit: { sha: string };
}

export interface GitHubCommitInfo {
  sha: string;
  commit: { message: string; author: { name: string; date: string } };
  html_url: string;
}

export interface GitHubWorkflowRunInfo {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_branch: string;
  head_sha: string;
  html_url: string;
  created_at: string;
}

export interface AgentDescriptor {
  id: string;
  name: string;
  phase: string;
  responsibility: string;
  inputs: string[];
  outputs: string[];
  permissions: string[];
  executionBoundary: string;
}

export interface CodeReviewRow {
  id: number;
  project_id: number;
  project_name?: string;
  file_path: string;
  line_number: number | null;
  rule_id: string;
  category: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Informational';
  title: string;
  description: string;
  recommendation: string;
  code_snippet: string;
  status: 'open' | 'acknowledged' | 'resolved';
  created_at: string;
}

export interface GeneratedTestRow {
  id: number;
  project_id: number;
  project_name?: string;
  issue_id: number | null;
  target_file: string;
  test_file_path: string;
  test_framework: string;
  test_type: 'unit' | 'integration' | 'regression';
  test_code: string;
  edge_cases_json: string;
  provider_used: string;
  status: 'generated' | 'passed' | 'failed';
  execution_output: string;
  duration_ms: number;
  created_at: string;
  updated_at: string;
}

export interface DependencyAnalysisRow {
  id: number;
  project_id: number;
  project_name?: string;
  package_name: string;
  current_version: string;
  source_file: string;
  risk_level: 'Critical' | 'High' | 'Medium' | 'Low' | 'None';
  advisory_id: string;
  issue_summary: string;
  upgrade_recommendation: string;
  upgrade_risk: 'Low' | 'Medium' | 'High';
  is_outdated: number;
  created_at: string;
}

export interface ArchitectureModule {
  path: string;
  imports: string[];
  importedByCount: number;
  lineCount: number;
}

export interface ApiEndpointExtract {
  method: string;
  routePath: string;
  filePath: string;
  lineNumber: number;
}

export interface ArchitectureReportRow {
  id: number;
  project_id: number;
  project_name?: string;
  summary: string;
  modules_json: string;
  api_endpoints_json: string;
  coupling_findings_json: string;
  scalability_risks_json: string;
  spof_findings_json: string;
  recommendations_json: string;
  mermaid_diagram: string;
  analyzed_at: string;
}

export interface ReleaseRiskFactor {
  factor: string;
  category: string;
  points: number;
  evidence: string;
}

export interface ReleaseAssessmentRow {
  id: number;
  project_id: number;
  project_name?: string;
  release_ref: string;
  risk_score: number;
  risk_level: 'Low' | 'Moderate' | 'High' | 'Critical';
  factors_json: string;
  recommendation: string;
  verification_required: number;
  created_at: string;
}

export interface IncidentRow {
  id: number;
  project_id: number | null;
  project_name?: string | null;
  endpoint_id: number | null;
  endpoint_name?: string | null;
  endpoint_url?: string | null;
  title: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  status: 'open' | 'investigating' | 'mitigated' | 'resolved';
  root_cause: string;
  correlated_signals_json: string;
  recovery_steps_json: string;
  log_excerpt: string;
  started_at: string;
  resolved_at: string | null;
}

export interface DocumentationArtifactRow {
  id: number;
  project_id: number;
  project_name?: string;
  doc_type: 'overview' | 'api' | 'setup' | 'architecture' | 'release_notes';
  title: string;
  content_markdown: string;
  generated_by_agent: string;
  provider_used: string;
  updated_at: string;
}

export interface OrganizationRow {
  id: number;
  name: string;
  slug: string;
  owner_id: number;
  my_role: string;
  member_count: number;
  created_at: string;
}

export interface TeamMembershipRow {
  id: number;
  organization_id: number;
  organization_name?: string;
  user_id: number;
  user_email: string;
  user_name: string;
  role: 'owner' | 'admin' | 'maintainer' | 'engineer' | 'viewer';
  created_at: string;
}

export interface RepositoryPermissionRow {
  id: number;
  project_id: number;
  project_name?: string;
  user_id: number;
  user_email: string;
  user_name: string;
  permission: 'read' | 'write' | 'approve' | 'admin';
  created_at: string;
}

export interface AuditLogRow {
  id: number;
  user_id: number | null;
  actor_name?: string;
  actor_email?: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  details_json: string;
  created_at: string;
}

