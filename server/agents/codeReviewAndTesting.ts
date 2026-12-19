import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { generateStructuredAI, type LLMConfig } from '../ai/llmProvider.ts';
import { isLocalTestExecutionAllowed } from '../execution/sandbox.ts';
import { redactSecrets, resolveSafePath, sanitizeForLLM } from '../security/guardrails.ts';

const execFileAsync = promisify(execFile);

export interface CodeReviewFinding {
  filePath: string;
  lineNumber: number | null;
  ruleId: string;
  category: 'quality' | 'logic' | 'duplication' | 'performance' | 'maintainability' | 'standards';
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Informational';
  title: string;
  description: string;
  recommendation: string;
  codeSnippet: string;
}

export interface GeneratedTestCandidate {
  targetFile: string;
  testFilePath: string;
  testFramework: 'unittest' | 'node:test';
  testType: 'unit' | 'integration' | 'regression';
  testCode: string;
  edgeCases: string[];
  providerUsed: string;
}

export interface ParsedLogDiagnosis {
  matchedFiles: Array<{ filePath: string; lineNumber: number | null; excerpt: string }>;
  errorSummary: string;
  rootCause: string;
  suggestedFix: string;
  certainty: 'confirmed' | 'potential';
  providerUsed: string;
  isDeterministicFallback: boolean;
}

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'build',
  '.next',
]);

function listSourceFiles(workspacePath: string): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile() && /\.(py|js|mjs|cjs|ts|tsx|jsx)$/.test(entry.name)) {
        out.push(path.relative(workspacePath, abs).replace(/\\/g, '/'));
      }
    }
  }
  walk(workspacePath);
  return out;
}

/**
 * Agent 2: AI Code Review Agent
 * Inspects source files for quality, logic risks, code duplication, performance, maintainability,
 * and coding standards using real line numbers and file paths only.
 */
export async function runCodeReviewAgent(
  workspacePath: string,
  llmConfig: LLMConfig
): Promise<{ findings: CodeReviewFinding[]; providerUsed: string; filesReviewed: number }> {
  const files = listSourceFiles(workspacePath).slice(0, 60);
  const findings: CodeReviewFinding[] = [];
  const blockMap = new Map<string, { filePath: string; lineNumber: number; snippet: string }>();

  for (const rel of files) {
    const abs = path.join(workspacePath, rel);
    let content = '';
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);

    // 1. Oversized file maintainability check
    if (lines.length > 450) {
      findings.push({
        filePath: rel,
        lineNumber: 1,
        ruleId: 'review-large-module',
        category: 'maintainability',
        severity: 'Medium',
        title: `Large module (${lines.length} lines) in ${rel}`,
        description: `File exceeds 450 lines (${lines.length} lines), increasing cognitive load and merge conflict probability.`,
        recommendation: 'Decompose cohesive responsibilities into smaller focused modules with explicit interfaces.',
        codeSnippet: lines.slice(0, 5).join('\n'),
      });
    }

    // 2. Duplicated 5-line blocks across source files
    for (let i = 0; i <= lines.length - 5; i++) {
      const slice = lines.slice(i, i + 5).map((l) => l.trim());
      if (slice.some((l) => l.length < 12) || slice.every((l) => l.startsWith('import ') || l.startsWith('from '))) {
        continue;
      }
      const normalized = slice.join('\n');
      const digest = crypto.createHash('sha1').update(normalized).digest('hex');
      const prev = blockMap.get(digest);
      if (prev && prev.filePath !== rel) {
        findings.push({
          filePath: rel,
          lineNumber: i + 1,
          ruleId: 'review-code-duplication',
          category: 'duplication',
          severity: 'Low',
          title: `Duplicated logic block matching ${prev.filePath}:${prev.lineNumber}`,
          description: `A 5-line code block starting at ${rel}:${i + 1} duplicates logic in ${prev.filePath}:${prev.lineNumber}.`,
          recommendation: 'Extract the repeated block into a shared helper function to prevent divergent bug fixes.',
          codeSnippet: redactSecrets(slice.join('\n')),
        });
        break;
      } else if (!prev) {
        blockMap.set(digest, { filePath: rel, lineNumber: i + 1, snippet: normalized });
      }
    }

    // 3. Per-line static quality, logic, performance, and standards rules
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const trimmed = line.trim();

      // Empty catch blocks
      if (/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(trimmed)) {
        findings.push({
          filePath: rel,
          lineNumber: idx + 1,
          ruleId: 'review-empty-catch',
          category: 'logic',
          severity: 'Medium',
          title: `Empty catch block in ${rel}:${idx + 1}`,
          description: 'Exceptions are silently swallowed without logging, telemetry, or fallback handling.',
          recommendation: 'Handle the specific error explicitly, record contextual diagnostics, or rethrow.',
          codeSnippet: trimmed,
        });
      }

      // Unchecked JSON.parse without try/catch in nearby lines
      if (/\bJSON\.parse\s*\(/.test(trimmed)) {
        const windowBefore = lines.slice(Math.max(0, idx - 6), idx).join('\n');
        if (!/\btry\s*\{/.test(windowBefore)) {
          findings.push({
            filePath: rel,
            lineNumber: idx + 1,
            ruleId: 'review-unguarded-json-parse',
            category: 'logic',
            severity: 'Medium',
            title: `Unguarded JSON.parse() in ${rel}:${idx + 1}`,
            description: 'Calling JSON.parse() outside a try/catch block throws an uncaught SyntaxError on malformed payloads.',
            recommendation: 'Wrap JSON.parse() in try/catch and return a validated error or safe fallback.',
            codeSnippet: trimmed,
          });
        }
      }

      // Loose equality == in JS/TS (skip comment lines)
      if (
        /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(rel) &&
        /[^!=]==[^=]/.test(trimmed) &&
        !trimmed.startsWith('//') &&
        !trimmed.startsWith('*') &&
        !trimmed.startsWith('/*')
      ) {
        findings.push({
          filePath: rel,
          lineNumber: idx + 1,
          ruleId: 'review-loose-equality',
          category: 'standards',
          severity: 'Low',
          title: `Loose equality operator (==) in ${rel}:${idx + 1}`,
          description: 'Loose equality triggers implicit type coercion bugs (e.g., "" == 0 evaluates true).',
          recommendation: 'Use strict equality (=== / !==) unless explicitly checking nullish values.',
          codeSnippet: trimmed,
        });
      }

      // Sync filesystem/process calls inside route/handler files
      if (/routes|controller|handler|api/i.test(rel) && /(readFileSync|writeFileSync|execSync)\s*\(/.test(trimmed)) {
        findings.push({
          filePath: rel,
          lineNumber: idx + 1,
          ruleId: 'review-sync-io-route',
          category: 'performance',
          severity: 'High',
          title: `Synchronous blocking I/O in request path (${rel}:${idx + 1})`,
          description: 'Synchronous file or process calls block the single-threaded Node.js event loop under concurrent traffic.',
          recommendation: 'Replace with async fs.promises or async execFile operations.',
          codeSnippet: trimmed,
        });
      }

      // Python mutable default arguments (def fn(x=[]):)
      if (rel.endsWith('.py') && /^\s*def\s+[A-Za-z0-9_]+\([^)]*=\s*(\[\]|\{\})/.test(line)) {
        findings.push({
          filePath: rel,
          lineNumber: idx + 1,
          ruleId: 'review-py-mutable-default',
          category: 'logic',
          severity: 'High',
          title: `Mutable default argument in Python function (${rel}:${idx + 1})`,
          description: 'Default list/dict values in Python function signatures are shared across all invocations, causing state leaks.',
          recommendation: 'Use `param=None` and initialize `param = [] if param is None else param` inside the function.',
          codeSnippet: trimmed,
        });
      }
    }
  }

  // Optional AI summary pass if external LLM is configured & reachable (non-blocking)
  let providerUsed = 'deterministic-rules';
  if (files.length > 0 && llmConfig.provider !== 'ollama') {
    const sampleFile = files[0];
    const sampleAbs = path.join(workspacePath, sampleFile);
    const sampleStat = fs.existsSync(sampleAbs) ? fs.statSync(sampleAbs) : null;
    const sampleText = sampleStat && sampleStat.size <= 512 * 1024 ? fs.readFileSync(sampleAbs, 'utf8') : '';
    const aiCheck = await generateStructuredAI<{ findings: CodeReviewFinding[] }>({
      systemPrompt:
        'You are a principal code reviewer. Only cite exact file paths and line numbers present in the supplied file. Respond with JSON.',
      userPrompt: [
        `Review file: ${sampleFile}`,
        sanitizeForLLM(sampleText, sampleFile, 3500),
        'Return JSON {"findings": [{"filePath": "...", "lineNumber": 1, "ruleId": "ai-review", "category": "quality", "severity": "Medium", "title": "...", "description": "...", "recommendation": "...", "codeSnippet": "..."}]} (max 2 findings, empty array if clean).',
      ].join('\n\n'),
      config: llmConfig,
      validate: (raw) => {
        if (!raw || typeof raw !== 'object') return null;
        const obj = raw as { findings?: unknown[] };
        if (!Array.isArray(obj.findings)) return null;
        const valid = obj.findings
          .filter((f): f is CodeReviewFinding => {
            if (!f || typeof f !== 'object') return false;
            const c = f as Partial<CodeReviewFinding>;
            return (
              typeof c.title === 'string' &&
              typeof c.description === 'string' &&
              c.filePath === sampleFile
            );
          })
          .slice(0, 2);
        return { findings: valid };
      },
      deterministicFallback: () => ({ findings: [] }),
    });
    if (!aiCheck.meta.isDeterministicFallback) {
      providerUsed = `${aiCheck.meta.providerUsed} (${aiCheck.meta.modelUsed})`;
      for (const extra of aiCheck.data.findings) {
        if (!findings.some((f) => f.filePath === extra.filePath && f.lineNumber === extra.lineNumber)) {
          findings.push({
            ...extra,
            ruleId: extra.ruleId || 'ai-code-review',
            category: extra.category || 'quality',
            severity: extra.severity || 'Medium',
            recommendation: extra.recommendation || 'Refactor according to project standards.',
            codeSnippet: redactSecrets(extra.codeSnippet || ''),
          });
        }
      }
    }
  }

  return {
    findings: findings.slice(0, 60),
    providerUsed,
    filesReviewed: files.length,
  };
}

/**
 * Agent 3 (Log & Stack Trace Debugger):
 * Parses application logs/stack traces, matches real workspace files & lines, and identifies root causes.
 */
export async function analyzeLogAndStackTrace(
  workspacePath: string,
  logText: string,
  llmConfig: LLMConfig
): Promise<ParsedLogDiagnosis> {
  const safeLogs = redactSecrets(logText).slice(0, 8000);
  const workspaceFiles = listSourceFiles(workspacePath);
  const matchedFiles: Array<{ filePath: string; lineNumber: number | null; excerpt: string }> = [];

  // Match Python tracebacks: File "path/to/file.py", line 42
  for (const m of safeLogs.matchAll(/File\s+"([^"]+)",\s+line\s+(\d+)/g)) {
    const rawFile = m[1].replace(/\\/g, '/');
    const lineNum = Number(m[2]);
    const relMatch = workspaceFiles.find((wf) => rawFile.endsWith(wf) || wf === rawFile);
    if (relMatch) {
      const content = fs.readFileSync(path.join(workspacePath, relMatch), 'utf8').split(/\r?\n/);
      const excerpt = content.slice(Math.max(0, lineNum - 3), lineNum + 2).join('\n');
      matchedFiles.push({ filePath: relMatch, lineNumber: lineNum, excerpt });
    }
  }

  // Match Node/TS frames: (src/foo.ts:18:5) or src/foo.ts(18,5)
  for (const m of safeLogs.matchAll(/([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|mjs|py)):(\d+)/g)) {
    const rawFile = m[1].replace(/\\/g, '/');
    const lineNum = Number(m[2]);
    const relMatch = workspaceFiles.find((wf) => rawFile.endsWith(wf) || wf === rawFile);
    if (relMatch && !matchedFiles.some((x) => x.filePath === relMatch && x.lineNumber === lineNum)) {
      const content = fs.readFileSync(path.join(workspacePath, relMatch), 'utf8').split(/\r?\n/);
      const excerpt = content.slice(Math.max(0, lineNum - 3), lineNum + 2).join('\n');
      matchedFiles.push({ filePath: relMatch, lineNumber: lineNum, excerpt });
    }
  }

  const lines = safeLogs.split(/\r?\n/).filter((l) => l.trim());
  const errorLine =
    lines.find((l) => /(Error|Exception|FATAL|Traceback|TypeError|SyntaxError|ReferenceError|ECONNREFUSED)/i.test(l)) ||
    lines[0] ||
    'No error line found in log input';

  let fallbackRootCause = `Failure observed in logs: ${errorLine}`;
  let fallbackFix = 'Inspect the failing module and validate inputs, environment variables, and external dependencies.';
  if (/ECONNREFUSED|ConnectionRefusedError/i.test(safeLogs)) {
    fallbackRootCause = 'Target downstream service or database socket refused connection.';
    fallbackFix = 'Verify target host/port readiness, startup order, and connection timeout/retry configuration.';
  } else if (/ModuleNotFoundError|Cannot find module|ERR_MODULE_NOT_FOUND/i.test(safeLogs)) {
    fallbackRootCause = 'Missing package dependency or invalid relative import path.';
    fallbackFix = 'Verify the package is declared in package.json/requirements.txt and installed in the build environment.';
  } else if (/KeyError|TypeError|Cannot read propert/i.test(safeLogs)) {
    fallbackRootCause = 'Null/undefined dereference or missing dictionary/object key at runtime.';
    fallbackFix = 'Add explicit null/key guards and schema validation before accessing nested properties.';
  }

  const aiResult = await generateStructuredAI<{
    errorSummary: string;
    rootCause: string;
    suggestedFix: string;
  }>({
    systemPrompt:
      'You are an expert debugging engineer. Analyze stack traces strictly from provided evidence without inventing line numbers.',
    userPrompt: [
      'Stack Trace / Build Logs:',
      sanitizeForLLM(safeLogs, 'stack_trace_logs', 4000),
      matchedFiles.length > 0
        ? `Matched Workspace Context:\n${matchedFiles
            .slice(0, 3)
            .map((mf) => `${mf.filePath}:${mf.lineNumber}\n${mf.excerpt}`)
            .join('\n---\n')}`
        : 'No workspace files matched directly in stack frames.',
      'Respond with JSON: {"errorSummary": "...", "rootCause": "...", "suggestedFix": "..."}',
    ].join('\n\n'),
    config: llmConfig,
    validate: (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const r = raw as Record<string, unknown>;
      if (typeof r.rootCause !== 'string' || typeof r.suggestedFix !== 'string') return null;
      return {
        errorSummary: typeof r.errorSummary === 'string' ? r.errorSummary : errorLine,
        rootCause: r.rootCause,
        suggestedFix: r.suggestedFix,
      };
    },
    deterministicFallback: () => ({
      errorSummary: errorLine,
      rootCause: fallbackRootCause,
      suggestedFix: fallbackFix,
    }),
  });

  return {
    matchedFiles: matchedFiles.slice(0, 8),
    errorSummary: aiResult.data.errorSummary,
    rootCause: aiResult.data.rootCause,
    suggestedFix: aiResult.data.suggestedFix,
    certainty: matchedFiles.length > 0 ? 'confirmed' : 'potential',
    providerUsed: `${aiResult.meta.providerUsed} (${aiResult.meta.modelUsed})`,
    isDeterministicFallback: aiResult.meta.isDeterministicFallback,
  };
}

/**
 * Agent 5: AI Test Generation Agent
 * Inspects source code for functions/exports missing tests and generates runnable unit/regression tests.
 */
export async function generateTestsForWorkspace(
  workspacePath: string,
  llmConfig: LLMConfig,
  options?: { targetFile?: string; issueTitle?: string; issueId?: number }
): Promise<{
  tests: GeneratedTestCandidate[];
  coverageGaps: string[];
}> {
  const allFiles = listSourceFiles(workspacePath);
  const existingTests = new Set(
    allFiles.filter((f) => /(^|\/)test_.*\.py$|\.(test|spec)\.(js|mjs|ts|tsx)$/i.test(f))
  );
  const candidateTargets = allFiles.filter(
    (f) => !existingTests.has(f) && /\.(py|js|mjs)$/.test(f)
  );

  const coverageGaps: string[] = [];
  for (const src of candidateTargets) {
    const base = path.basename(src, path.extname(src));
    const hasMatch = [...existingTests].some((t) => t.includes(base));
    if (!hasMatch) {
      coverageGaps.push(src);
    }
  }

  let targetsToGenerate: string[];
  if (options?.targetFile) {
    const safeTarget = resolveSafePath(workspacePath, options.targetFile);
    if (!fs.existsSync(safeTarget) || !fs.statSync(safeTarget).isFile()) {
      throw new Error(`Target source file not found in workspace: ${options.targetFile}`);
    }
    const relNormalized = path.relative(workspacePath, safeTarget).replace(/\\/g, '/');
    targetsToGenerate = [relNormalized];
  } else {
    targetsToGenerate = (coverageGaps.length > 0 ? coverageGaps : candidateTargets).slice(0, 3);
  }

  const generated: GeneratedTestCandidate[] = [];

  for (const rel of targetsToGenerate) {
    const content = fs.readFileSync(resolveSafePath(workspacePath, rel), 'utf8');
    const isPy = rel.endsWith('.py');
    const base = path.basename(rel, path.extname(rel)).replace(/[^A-Za-z0-9_]/g, '_');
    const dirName = path.dirname(rel) === '.' ? '' : `${path.dirname(rel)}/`;

    if (isPy) {
      const fnMatches = [...content.matchAll(/^def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/gm)].map(
        (m) => ({ name: m[1], params: m[2] })
      );
      const importMod = rel.replace(/\.py$/, '').replace(/\//g, '.');
      const testFilePath = `${dirName}test_deploymind_${base}.py`;
      const primaryFn = fnMatches[0];
      const deterministicPyTest = [
        'import unittest',
        `import ${importMod} as target_module`,
        '',
        `class Test${base.charAt(0).toUpperCase() + base.slice(1)}(unittest.TestCase):`,
        '    def test_module_loads(self):',
        '        self.assertIsNotNone(target_module)',
        '',
        ...(primaryFn
          ? [
              `    def test_${primaryFn.name}_callable(self):`,
              `        self.assertTrue(callable(getattr(target_module, "${primaryFn.name}", None)))`,
              '',
            ]
          : []),
        'if __name__ == "__main__":',
        '    unittest.main()',
        '',
      ].join('\n');

      const aiRes = await generateStructuredAI<{ testCode: string; edgeCases: string[] }>({
        systemPrompt:
          'You are an automated Python unittest engineer. Generate clean, self-contained unittest code without external network calls.',
        userPrompt: [
          `Target file: ${rel}`,
          options?.issueTitle ? `Regression context: ${options.issueTitle}` : '',
          sanitizeForLLM(content, rel, 3500),
          `Return JSON: {"testCode": "valid python unittest file importing ${importMod}", "edgeCases": ["edge case 1", "edge case 2"]}`,
        ].join('\n\n'),
        config: llmConfig,
        validate: (raw) => {
          if (!raw || typeof raw !== 'object') return null;
          const r = raw as Record<string, unknown>;
          if (typeof r.testCode !== 'string' || !r.testCode.includes('unittest')) return null;
          return {
            testCode: r.testCode,
            edgeCases: Array.isArray(r.edgeCases) ? r.edgeCases.map(String).slice(0, 6) : [],
          };
        },
        deterministicFallback: () => ({
          testCode: deterministicPyTest,
          edgeCases: [
            primaryFn ? `Verify ${primaryFn.name}() handles empty or boundary arguments` : 'Verify module initialization without side effects',
            'Ensure exceptions are explicit rather than silently swallowed',
          ],
        }),
      });

      generated.push({
        targetFile: rel,
        testFilePath,
        testFramework: 'unittest',
        testType: options?.issueId ? 'regression' : 'unit',
        testCode: aiRes.data.testCode,
        edgeCases: aiRes.data.edgeCases,
        providerUsed: aiRes.meta.isDeterministicFallback
          ? 'deterministic-rules'
          : `${aiRes.meta.providerUsed} (${aiRes.meta.modelUsed})`,
      });
    } else {
      const exportMatches = [
        ...content.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)/g),
      ].map((m) => m[1]);
      const testFilePath = `${dirName}${base}.deploymind.test.mjs`;
      const relImport = `./${path.basename(rel)}`;
      const deterministicNodeTest = [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        `import * as targetModule from '${relImport}';`,
        '',
        `test('${rel} exports expected module members', () => {`,
        '  assert.ok(targetModule);',
        ...(exportMatches[0]
          ? [`  assert.equal(typeof targetModule.${exportMatches[0]}, 'function');`]
          : []),
        '});',
        '',
      ].join('\n');

      generated.push({
        targetFile: rel,
        testFilePath,
        testFramework: 'node:test',
        testType: options?.issueId ? 'regression' : 'unit',
        testCode: deterministicNodeTest,
        edgeCases: [
          exportMatches[0] ? `Boundary input check for ${exportMatches[0]}()` : `Module load check for ${rel}`,
          'Malformed payload / unexpected type rejection',
        ],
        providerUsed: 'deterministic-rules',
      });
    }
  }

  return { tests: generated, coverageGaps };
}

/**
 * Materializes a generated test file and executes it ONLY when local test execution
 * is explicitly opted in outside production. Never runs untrusted code on production hosts.
 */
export async function runGeneratedTestInSandbox(opts: {
  workspacePath: string;
  testFilePath: string;
  testFramework: string;
  testCode: string;
}): Promise<{ passed: boolean; executed: boolean; output: string; durationMs: number }> {
  if (!isLocalTestExecutionAllowed()) {
    return {
      passed: false,
      executed: false,
      output:
        'Test execution disabled: no isolated container/microVM sandbox is configured on this server. Export the generated test file and run it inside an isolated container or CI environment.',
      durationMs: 0,
    };
  }

  const safePath = resolveSafePath(opts.workspacePath, opts.testFilePath);
  fs.mkdirSync(path.dirname(safePath), { recursive: true });
  fs.writeFileSync(safePath, opts.testCode, 'utf8');

  const start = Date.now();
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  const sanitizedEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: opts.workspacePath,
    PYTHONDONTWRITEBYTECODE: '1',
  };

  try {
    if (opts.testFramework === 'unittest' || opts.testFilePath.endsWith('.py')) {
      const { stdout, stderr } = await execFileAsync(pythonBin, ['-m', 'unittest', opts.testFilePath], {
        cwd: opts.workspacePath,
        timeout: 15000,
        maxBuffer: 512 * 1024,
        env: sanitizedEnv,
        shell: false,
      });
      return {
        passed: true,
        executed: true,
        output: redactSecrets([stdout, stderr].filter(Boolean).join('\n') || 'Python unittest passed'),
        durationMs: Date.now() - start,
      };
    }

    const { stdout, stderr } = await execFileAsync('node', ['--test', opts.testFilePath], {
      cwd: opts.workspacePath,
      timeout: 15000,
      maxBuffer: 512 * 1024,
      env: sanitizedEnv,
      shell: false,
    });
    return {
      passed: true,
      executed: true,
      output: redactSecrets([stdout, stderr].filter(Boolean).join('\n') || 'Node test passed'),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      passed: false,
      executed: true,
      output: redactSecrets([e.stdout, e.stderr, e.message].filter(Boolean).join('\n')),
      durationMs: Date.now() - start,
    };
  }
}
