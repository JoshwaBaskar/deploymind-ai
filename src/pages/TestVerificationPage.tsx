import React, { useEffect, useState } from 'react';
import { CheckCircle2, FlaskConical, Play, Sparkles, XCircle } from 'lucide-react';
import {
  CodeViewer,
  EmptyState,
  ErrorBanner,
  MetricCard,
  PageHeader,
  SkeletonGrid,
  SurfaceCard,
} from '../components/DesignSystem.tsx';
import { WorkflowStatusLabel } from '../components/StatusText.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { apiClient, extractErrorMessage } from '../services/api.ts';
import type { GeneratedTestRow, Project } from '../types/deploymind.ts';

function parseStringList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function TestVerificationPage() {
  const { pushToast } = useToast();
  const [tests, setTests] = useState<GeneratedTestRow[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [selectedTest, setSelectedTest] = useState<GeneratedTestRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [runningId, setRunningId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const loadData = async (keepId?: number) => {
    setLoading(true);
    setError('');
    try {
      const [testsRes, projRes] = await Promise.all([
        apiClient.get<{ tests: GeneratedTestRow[] }>('/tests'),
        apiClient.get<{ projects: Project[] }>('/projects'),
      ]);
      setTests(testsRes.data.tests);
      setProjects(projRes.data.projects);
      if (projRes.data.projects.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(projRes.data.projects[0].id));
      }
      if (testsRes.data.tests.length > 0) {
        const target =
          (keepId && testsRes.data.tests.find((t) => t.id === keepId)) ||
          (selectedTest && testsRes.data.tests.find((t) => t.id === selectedTest.id)) ||
          testsRes.data.tests[0];
        setSelectedTest(target);
      } else {
        setSelectedTest(null);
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

  const handleGenerate = async () => {
    if (!selectedProjectId) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiClient.post<{ generatedCount: number; coverageGaps: string[] }>(
        `/projects/${selectedProjectId}/tests/generate`
      );
      pushToast({
        title: 'Test Suites Generated',
        message: `Generated ${res.data.generatedCount} test file(s). Click Run Test to verify in sandbox.`,
        variant: 'success',
      });
      await loadData();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  const handleRunTest = async (testRow: GeneratedTestRow) => {
    setRunningId(testRow.id);
    setError('');
    try {
      const res = await apiClient.post<{
        test: GeneratedTestRow;
        execution: { passed: boolean; executed?: boolean; output?: string };
      }>(`/tests/${testRow.id}/run`);
      const executed = res.data.execution.executed !== false;
      pushToast({
        title: !executed
          ? 'Sandbox Execution Disabled'
          : res.data.execution.passed
          ? 'Test Suite Passed'
          : 'Test Suite Failed',
        message: !executed
          ? res.data.execution.output || 'Run generated tests inside an isolated container or CI environment.'
          : `${testRow.test_file_path} executed in sandbox.`,
        variant: !executed ? 'info' : res.data.execution.passed ? 'success' : 'error',
      });
      await loadData(testRow.id);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setRunningId(null);
    }
  };

  const passedCount = tests.filter((t) => t.status === 'passed').length;
  const failedCount = tests.filter((t) => t.status === 'failed').length;
  const unexecutedCount = tests.filter((t) => t.status === 'generated').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Testing &amp; Verification"
        description="Identify uncovered source modules, generate unit and regression suites, and execute them safely inside the isolated workspace sandbox. Generated tests are explicitly separated from executed pass/fail runs."
        actions={
          <>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              aria-label="Select project for test generation"
              className="h-9 px-3 rounded-lg border border-slate-200 dark:border-white/12 bg-white dark:bg-[#172B46]/65 text-xs text-slate-900 dark:text-slate-100"
            >
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={generating || !selectedProjectId}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg dm-btn-primary disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{generating ? 'Generating...' : 'Generate Tests'}</span>
            </button>
          </>
        }
      />

      <ErrorBanner message={error} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          label="Total Suites"
          value={tests.length}
          detail="Generated across workspaces"
          icon={<FlaskConical className="h-4 w-4" />}
        />
        <MetricCard
          label="Executed & Passed"
          value={passedCount}
          detail="Verified in sandbox"
          icon={<CheckCircle2 className="h-4 w-4" />}
          accentClass="text-emerald-500"
        />
        <MetricCard
          label="Executed & Failed"
          value={failedCount}
          detail="Requires test or code fix"
          icon={<XCircle className="h-4 w-4" />}
          accentClass="text-red-500"
        />
        <MetricCard
          label="Not Yet Executed"
          value={unexecutedCount}
          detail="Generated only — awaiting run"
          icon={<Play className="h-4 w-4" />}
          accentClass="text-amber-500"
        />
      </div>

      {loading ? (
        <SkeletonGrid count={3} />
      ) : tests.length === 0 ? (
        <EmptyState
          icon={<FlaskConical className="h-5 w-5" />}
          title="No generated test suites yet"
          description="Select a project above and click Generate Tests to inspect uncovered functions and stage runnable unit tests."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <SurfaceCard className="lg:col-span-5 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/12 font-display text-sm font-semibold text-slate-900 dark:text-white">
              Generated Test Queue ({tests.length})
            </div>
            <div className="divide-y divide-slate-100 dark:divide-[#1d2940] max-h-[600px] overflow-y-auto">
              {tests.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTest(t)}
                  className={`w-full text-left px-5 py-3.5 flex items-center justify-between gap-3 transition-colors ${
                    selectedTest?.id === t.id
                      ? 'bg-blue-50 dark:bg-blue-500/10'
                      : 'hover:bg-slate-50 dark:hover:bg-white/10'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {t.test_file_path}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {t.project_name} · {t.test_framework} · {t.test_type}
                    </div>
                  </div>
                  <WorkflowStatusLabel status={t.status} />
                </button>
              ))}
            </div>
          </SurfaceCard>

          {selectedTest && (
            <div className="lg:col-span-7 space-y-4">
              <SurfaceCard className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white font-mono truncate">
                        {selectedTest.test_file_path}
                      </h2>
                      <WorkflowStatusLabel status={selectedTest.status} />
                    </div>
                    <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Target: <span className="font-mono">{selectedTest.target_file}</span> · Framework:{' '}
                      {selectedTest.test_framework} · Generator: {selectedTest.provider_used}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRunTest(selectedTest)}
                    disabled={runningId === selectedTest.id}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>{runningId === selectedTest.id ? 'Executing...' : 'Run in Sandbox'}</span>
                  </button>
                </div>

                {parseStringList(selectedTest.edge_cases_json).length > 0 && (
                  <div className="text-xs">
                    <div className="font-semibold text-slate-500 dark:text-slate-400 mb-1">
                      Covered Edge Cases
                    </div>
                    <ul className="list-disc pl-5 text-slate-700 dark:text-slate-300 space-y-1">
                      {parseStringList(selectedTest.edge_cases_json).map((ec, i) => (
                        <li key={i}>{ec}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 dark:border-white/12 overflow-hidden">
                  <div className="px-3 py-1.5 bg-slate-100 dark:bg-[#172B46]/70 border-b border-slate-200 dark:border-white/12 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {selectedTest.test_file_path}
                  </div>
                  <CodeViewer
                    code={selectedTest.test_code}
                    filePath={selectedTest.test_file_path}
                    maxHeightClass="max-h-72"
                  />
                </div>

                {selectedTest.execution_output && (
                  <div>
                    <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 flex items-center justify-between">
                      <span>Sandbox Execution Output</span>
                      <span className="font-mono tabular-nums">{selectedTest.duration_ms} ms</span>
                    </div>
                    <pre className="p-3 rounded-lg bg-[#0f1d33] border border-white/12 text-slate-200 font-mono text-[11px] overflow-x-auto max-h-48">
                      {selectedTest.execution_output}
                    </pre>
                  </div>
                )}
              </SurfaceCard>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
