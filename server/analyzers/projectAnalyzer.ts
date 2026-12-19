import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import ts from 'typescript';
import { redactSecrets } from '../security/guardrails.ts';

const execFileAsync = promisify(execFile);

export interface DetectedFinding {
  issueCode: string;
  title: string;
  category: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Informational';
  filePath: string | null;
  lineNumber: number | null;
  errorMessage: string;
  codeSnippet: string;
  ruleId: string;
  rootCause: string;
  aiExplanation: string;
  suggestedSolution: string;
  proposedCode: string | null;
  changeReason: string;
  confidence: number;
}

export interface ProjectIntelligenceReport {
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  buildCommands: string[];
  testCommands: string[];
  dependencies: Array<{ name: string; version: string; source: string; dev: boolean }>;
  folderSummary: {
    totalFiles: number;
    directories: string[];
    keyFiles: string[];
  };
  referencedEnvVars: string[];
  findings: DetectedFinding[];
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
  '.pytest_cache',
]);

function walkWorkspace(rootDir: string): { files: string[]; directories: string[] } {
  const files: string[] = [];
  const directories: string[] = [];

  function recurse(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        directories.push(relPath);
        recurse(fullPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  }

  recurse(rootDir);
  return { files, directories };
}

function synthesizeFallbackFix(
  ruleId: string,
  filePath: string | null,
  originalContent: string,
  errorMessage: string
): {
  rootCause: string;
  aiExplanation: string;
  suggestedSolution: string;
  proposedCode: string | null;
  changeReason: string;
  confidence: number;
} {
  if (ruleId === 'py-subprocess-shell') {
    const fixed = originalContent.replace(/,\s*shell\s*=\s*True/g, ', shell=False');
    return {
      rootCause: 'Subprocess is invoked with shell=True, spawning an OS shell that interprets metacharacters.',
      aiExplanation:
        'Passing shell=True allows attackers who influence command arguments to inject arbitrary shell commands (;, &&, |).',
      suggestedSolution: 'Replace shell=True with shell=False and pass command tokens as a list.',
      proposedCode: fixed !== originalContent ? fixed : null,
      changeReason: 'Disabled OS shell invocation by switching shell=True to shell=False.',
      confidence: 92,
    };
  }

  if (ruleId === 'js-eval-usage' || ruleId === 'py-unsafe-eval') {
    const fixed = originalContent
      .replace(/eval\(([^)]+)\)/g, 'JSON.parse($1)')
      .replace(/ast\.literal_eval/g, 'ast.literal_eval');
    const isPy = filePath?.endsWith('.py');
    const pyFixed = isPy
      ? originalContent.replace(/\beval\(/g, 'ast.literal_eval(')
      : fixed;
    return {
      rootCause: 'Dynamic code evaluation (eval/exec) executes arbitrary strings as code.',
      aiExplanation:
        'Using eval() on configuration, expressions, or user payloads creates a remote code execution vector and disables static analysis.',
      suggestedSolution: isPy
        ? 'Use ast.literal_eval() or a safe parser instead of eval().'
        : 'Use JSON.parse() or an explicit expression parser instead of eval().',
      proposedCode: pyFixed !== originalContent ? (isPy && !pyFixed.includes('import ast') ? `import ast\n${pyFixed}` : pyFixed) : null,
      changeReason: isPy
        ? 'Replaced unsafe eval() with ast.literal_eval() for safe literal parsing.'
        : 'Replaced unsafe eval() with JSON.parse().',
      confidence: 84,
    };
  }

  if (ruleId === 'py-bare-except') {
    const fixed = originalContent.replace(/^(\s*)except\s*:/gm, '$1except Exception as exc:');
    return {
      rootCause: 'A bare except: block catches BaseException subclasses including SystemExit and KeyboardInterrupt.',
      aiExplanation:
        'Catching all exceptions silently hides critical runtime faults, syntax errors in dynamic paths, and process shutdown signals.',
      suggestedSolution: 'Catch explicit Exception subclasses (`except Exception as exc:`) and log or re-raise.',
      proposedCode: fixed !== originalContent ? fixed : null,
      changeReason: 'Narrowed bare except: to except Exception as exc: to avoid masking termination signals.',
      confidence: 90,
    };
  }

  if (ruleId === 'py-hardcoded-secret' || ruleId === 'js-hardcoded-secret') {
    const isPy = filePath?.endsWith('.py');
    let fixed = originalContent;
    if (isPy) {
      fixed = originalContent.replace(
        /^(\s*)([A-Za-z_]*(?:api_?key|secret|token|password)[A-Za-z_]*)\s*=\s*['"][^'"]{8,}['"]/gim,
        '$1$2 = os.environ.get("$2", "")'
      );
      if (fixed !== originalContent && !fixed.includes('import os')) {
        fixed = `import os\n${fixed}`;
      }
    } else {
      fixed = originalContent.replace(
        /^(\s*(?:const|let|var)\s+)([A-Za-z_]*(?:api_?key|secret|token|password)[A-Za-z_]*)\s*=\s*['"][^'"]{8,}['"]/gim,
        '$1$2 = process.env.$2 || ""'
      );
    }
    return {
      rootCause: 'A credential or API key literal is embedded directly in source code.',
      aiExplanation:
        'Hardcoded secrets persist in Git history and can be extracted by anyone with repository read access or build artifact access.',
      suggestedSolution: 'Load the credential from environment variables at runtime and rotate the exposed key.',
      proposedCode: fixed !== originalContent ? fixed : null,
      changeReason: 'Moved hardcoded credential literal to runtime environment variable lookup.',
      confidence: 94,
    };
  }

  if (ruleId === 'missing-env-example-key') {
    return {
      rootCause: errorMessage,
      aiExplanation:
        'Application code reads environment variables that are absent from .env.example, causing undocumented runtime crashes across deployments.',
      suggestedSolution: 'Document every required environment variable name (with blank or placeholder value) in .env.example.',
      proposedCode: null,
      changeReason: 'Add missing variable names to .env.example.',
      confidence: 88,
    };
  }

  if (ruleId === 'py-ast-syntax' || ruleId === 'js-syntax-error') {
    return {
      rootCause: errorMessage,
      aiExplanation:
        'A syntax or parse error prevents the interpreter or bundler from loading this module during build or startup.',
      suggestedSolution: 'Inspect the reported line for missing delimiters, colons, brackets, or invalid tokens.',
      proposedCode: null,
      changeReason: 'Manual or AI-assisted syntax fix required at the reported line.',
      confidence: 78,
    };
  }

  return {
    rootCause: errorMessage,
    aiExplanation: `Static and configuration analysis flagged this issue under rule ${ruleId}.`,
    suggestedSolution: 'Review the flagged line and apply the recommended secure configuration or dependency fix.',
    proposedCode: null,
    changeReason: `Addresses ${ruleId}`,
    confidence: 75,
  };
}
function analyzeTypeScriptDiagnostics(
  workspacePath: string,
  files: string[]
): DetectedFinding[] {
  const findings: DetectedFinding[] = [];

  const tsFiles = files.filter((file) =>
    /\.(ts|tsx)$/.test(file) &&
    !file.endsWith('.d.ts')
  );

  if (tsFiles.length === 0) {
    return findings;
  }

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    jsx: ts.JsxEmit.ReactJSX,
    types: [],
  };

  const normalizedFiles = tsFiles.map((file) =>
    path.resolve(workspacePath, file)
  );

  const rootNames = normalizedFiles.filter((file) =>
    fs.existsSync(file)
  );

  try {
    const host = ts.createCompilerHost(compilerOptions);
    host.getCurrentDirectory = () => workspacePath;

    const program = ts.createProgram({
      rootNames,
      options: compilerOptions,
      host,
    });

    const diagnostics = ts.getPreEmitDiagnostics(program);

    for (const diagnostic of diagnostics) {
      if (!diagnostic.file || diagnostic.start === undefined) {
        continue;
      }

      const filePath = path.relative(
        workspacePath,
        diagnostic.file.fileName
      ).replace(/\\/g, '/');

      if (!normalizedFiles.includes(path.resolve(diagnostic.file.fileName))) {
        continue;
      }

      const position = diagnostic.file.getLineAndCharacterOfPosition(
        diagnostic.start
      );

      const lineNumber = position.line + 1;

      const message = redactSecrets(
        ts.flattenDiagnosticMessageText(
          diagnostic.messageText,
          ' '
        )
      );

      const sourceLines = diagnostic.file.text.split(/\r?\n/);
      const codeSnippet = redactSecrets(
        sourceLines[position.line] || ''
      );

      const diagnosticCode = diagnostic.code;
      const ruleId = `ts-compiler-${diagnosticCode}`;

      const severity: DetectedFinding['severity'] =
        diagnostic.category === ts.DiagnosticCategory.Error
          ? 'High'
          : 'Medium';

      const synth = synthesizeFallbackFix(
        'ts-compiler-error',
        filePath,
        diagnostic.file.text,
        message
      );

      findings.push({
        issueCode: `TS-${diagnosticCode}-${lineNumber}`,
        title: `TypeScript compiler error TS${diagnosticCode}`,
        category: 'type_error',
        severity,
        filePath,
        lineNumber,
        errorMessage: message,
        codeSnippet,
        ruleId,
        ...synth,
      });
    }
  } catch (error) {
    console.error(
      '[DeployMind] TypeScript static analysis failed:',
      error instanceof Error ? error.message : String(error)
    );
  }

  return findings;
}
export async function analyzeProjectWorkspace(workspacePath: string): Promise<ProjectIntelligenceReport> {
  const { files, directories } = walkWorkspace(workspacePath);
  const langSet = new Set<string>();
  const frameworkSet = new Set<string>();
  const pkgManagerSet = new Set<string>();
  const buildCommands = new Set<string>();
  const testCommands = new Set<string>();
  const dependencies: Array<{ name: string; version: string; source: string; dev: boolean }> = [];
  const referencedEnvVars = new Set<string>();
  const findings: DetectedFinding[] = [];
// Run static TypeScript compiler diagnostics
findings.push(...analyzeTypeScriptDiagnostics(workspacePath, files));
  // Detect languages from extensions
  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    if (ext === '.py') langSet.add('Python');
    if (ext === '.ts' || ext === '.tsx') langSet.add('TypeScript');
    if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') langSet.add('JavaScript');
    if (ext === '.go') langSet.add('Go');
    if (ext === '.rs') langSet.add('Rust');
    if (ext === '.tf') langSet.add('Terraform HCL');
    if (rel.toLowerCase().includes('dockerfile')) langSet.add('Docker');
  }

  // Inspect package.json
  const pkgJsonPath = path.join(workspacePath, 'package.json');
  if (fs.existsSync(pkgJsonPath)) {
    pkgManagerSet.add(
      fs.existsSync(path.join(workspacePath, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(workspacePath, 'yarn.lock'))
        ? 'yarn'
        : 'npm'
    );
    try {
      const rawPkg = fs.readFileSync(pkgJsonPath, 'utf8');
      const pkg = JSON.parse(rawPkg) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };

      if (pkg.scripts?.build) buildCommands.add(`npm run build (${pkg.scripts.build})`);
      if (pkg.scripts?.test && !pkg.scripts.test.includes('no test specified')) {
        testCommands.add(`npm test (${pkg.scripts.test})`);
      }
      if (pkg.scripts?.lint) testCommands.add(`npm run lint (${pkg.scripts.lint})`);

      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [name, version] of Object.entries(pkg.dependencies || {})) {
        dependencies.push({ name, version, source: 'package.json', dev: false });
      }
      for (const [name, version] of Object.entries(pkg.devDependencies || {})) {
        dependencies.push({ name, version, source: 'package.json', dev: true });
      }

      if (allDeps.react) frameworkSet.add('React');
      if (allDeps.next) frameworkSet.add('Next.js');
      if (allDeps.express) frameworkSet.add('Express');
      if (allDeps.fastify) frameworkSet.add('Fastify');
      if (allDeps.vite) frameworkSet.add('Vite');
      if (allDeps.tailwindcss || allDeps['@tailwindcss/vite']) frameworkSet.add('Tailwind CSS');

      // Dependency conflict / unpinned check
      for (const [depName, ver] of Object.entries(allDeps)) {
        if (ver === '*' || ver === 'latest') {
          const msg = `Dependency "${depName}" uses unpinned version "${ver}", risking non-reproducible builds.`;
          const synth = synthesizeFallbackFix('unpinned-dependency', 'package.json', rawPkg, msg);
          findings.push({
            issueCode: `DEP-UNPIN-${depName.toUpperCase()}`,
            title: `Unpinned dependency version for ${depName}`,
            category: 'dependency',
            severity: 'Medium',
            filePath: 'package.json',
            lineNumber: 1,
            errorMessage: msg,
            codeSnippet: `"${depName}": "${ver}"`,
            ruleId: 'unpinned-dependency',
            ...synth,
          });
        }
      }
    } catch (err) {
      const msg = `Invalid JSON in package.json: ${err instanceof Error ? err.message : 'parse error'}`;
      const synth = synthesizeFallbackFix('json-syntax-error', 'package.json', '', msg);
      findings.push({
        issueCode: 'PKG-JSON-ERR',
        title: 'Malformed package.json manifest',
        category: 'configuration',
        severity: 'Critical',
        filePath: 'package.json',
        lineNumber: 1,
        errorMessage: msg,
        codeSnippet: '',
        ruleId: 'json-syntax-error',
        ...synth,
      });
    }
  }

  // Inspect requirements.txt & pyproject.toml
  const reqTxtPath = path.join(workspacePath, 'requirements.txt');
  if (fs.existsSync(reqTxtPath)) {
    pkgManagerSet.add('pip');
    testCommands.add('pytest');
    const reqContent = fs.readFileSync(reqTxtPath, 'utf8');
    const seen = new Map<string, string[]>();
    const reqLines = reqContent.split(/\r?\n/);

    reqLines.forEach((rawLine, idx) => {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) return;
      const match = line.match(/^([A-Za-z0-9_.-]+)(.*)$/);
      if (match) {
        const pkgName = match[1].toLowerCase();
        const verSpec = match[2].trim() || 'unpinned';
        dependencies.push({ name: match[1], version: verSpec, source: 'requirements.txt', dev: false });
        if (pkgName === 'fastapi') frameworkSet.add('FastAPI');
        if (pkgName === 'django') frameworkSet.add('Django');
        if (pkgName === 'flask') frameworkSet.add('Flask');
        if (pkgName === 'sqlalchemy') frameworkSet.add('SQLAlchemy');
        if (pkgName === 'pytest') frameworkSet.add('Pytest');

        const list = seen.get(pkgName) || [];
        list.push(verSpec);
        seen.set(pkgName, list);

        if (list.length > 1) {
          const msg = `Conflicting duplicate requirement for "${match[1]}" in requirements.txt (${list.join(' vs ')}).`;
          const synth = synthesizeFallbackFix('dep-conflict', 'requirements.txt', reqContent, msg);
          findings.push({
            issueCode: `PY-DEP-CONFLICT-${idx + 1}`,
            title: `Duplicate/conflicting Python dependency: ${match[1]}`,
            category: 'dependency',
            severity: 'High',
            filePath: 'requirements.txt',
            lineNumber: idx + 1,
            errorMessage: msg,
            codeSnippet: line,
            ruleId: 'dep-conflict',
            ...synth,
          });
        }
      }
    });
  }

  // Run Python AST & Security Scanner via python3 if .py files exist
  
  // Run Python AST & Security Scanner using the platform's Python executable
  if (langSet.has('Python')) {
    const scannerScript = path.resolve(
      process.cwd(),
      'server/analyzers/pythonScanner.py'
    );

    if (fs.existsSync(scannerScript)) {
      const pythonCommand =
        process.platform === 'win32' ? 'python' : 'python3';

      try {
        const { stdout } = await execFileAsync(
          pythonCommand,
          [scannerScript, workspacePath],
          {
            timeout: 15000,
            env: process.env,
          }
        );

        const pyData = JSON.parse(stdout) as {
          findings?: Array<{
            issue_code: string;
            title: string;
            category: string;
            severity: DetectedFinding['severity'];
            file_path: string;
            line_number: number;
            error_message: string;
            code_snippet: string;
            rule_id: string;
          }>;
          env_vars?: string[];
        };

        for (const env of pyData.env_vars || []) {
          referencedEnvVars.add(env);
        }

        for (const f of pyData.findings || []) {
          const fullFile = path.join(workspacePath, f.file_path);
          const original = fs.existsSync(fullFile)
            ? fs.readFileSync(fullFile, 'utf8')
            : '';

          const synth = synthesizeFallbackFix(
            f.rule_id,
            f.file_path,
            original,
            f.error_message
          );

          findings.push({
            issueCode: f.issue_code,
            title: f.title,
            category: f.category,
            severity: f.severity,
            filePath: f.file_path,
            lineNumber: f.line_number,
            errorMessage: f.error_message,
            codeSnippet: redactSecrets(f.code_snippet),
            ruleId: f.rule_id,
            ...synth,
          });
        }
      } catch (error) {
        throw new Error(
          `Python security scanner failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
    }
  }


  // Scan JS/TS files for syntax, process.env, and security patterns
  const jsFiles = files.filter((f) => /\.(js|mjs|cjs|ts|tsx|jsx)$/.test(f));
  for (const rel of jsFiles) {
    const fullPath = path.join(workspacePath, rel);
    const content = fs.readFileSync(fullPath, 'utf8');
    const lines = content.split(/\r?\n/);

    // Check plain .js/.mjs syntax using `node --check`
    if (/\.(js|mjs|cjs)$/.test(rel)) {
      try {
        await execFileAsync('node', ['--check', fullPath], {
          timeout: 5000,
          env: { PATH: process.env.PATH || '/usr/bin:/bin' },
        });
      } catch (err) {
        const stderr = (err as { stderr?: string }).stderr || 'JavaScript syntax check failed';
        const lineMatch = stderr.match(/:(\d+)/);
        const lineNum = lineMatch ? Number(lineMatch[1]) : 1;
        const msg = redactSecrets(stderr.split('\n').slice(0, 3).join(' '));
        const synth = synthesizeFallbackFix('js-syntax-error', rel, content, msg);
        findings.push({
          issueCode: `JS-SYNTAX-${lineNum}`,
          title: `JavaScript SyntaxError in ${rel}`,
          category: 'syntax_error',
          severity: 'Critical',
          filePath: rel,
          lineNumber: lineNum,
          errorMessage: msg,
          codeSnippet: lines[lineNum - 1] || '',
          ruleId: 'js-syntax-error',
          ...synth,
        });
      }
    }

    // Collect process.env.VAR references & check JS security patterns
    lines.forEach((line, idx) => {
      const envMatches = line.matchAll(/process\.env\.([A-Z0-9_]+)/g);
      for (const m of envMatches) {
        referencedEnvVars.add(m[1]);
      }

      if (/\beval\s*\(/.test(line)) {
        const msg = 'Direct eval() call poses remote code execution risk.';
        const synth = synthesizeFallbackFix('js-eval-usage', rel, content, msg);
        findings.push({
          issueCode: `JS-SEC-EVAL-${idx + 1}`,
          title: `Unsafe eval() in ${rel}`,
          category: 'security',
          severity: 'Critical',
          filePath: rel,
          lineNumber: idx + 1,
          errorMessage: msg,
          codeSnippet: line.trim(),
          ruleId: 'js-eval-usage',
          ...synth,
        });
      }

      if (/dangerouslySetInnerHTML/.test(line)) {
        const msg = 'dangerouslySetInnerHTML can expose the UI to Cross-Site Scripting if input is unsanitized.';
        const synth = synthesizeFallbackFix('js-xss-html', rel, content, msg);
        findings.push({
          issueCode: `JS-SEC-XSS-${idx + 1}`,
          title: `Potential XSS sink (dangerouslySetInnerHTML) in ${rel}`,
          category: 'security',
          severity: 'High',
          filePath: rel,
          lineNumber: idx + 1,
          errorMessage: msg,
          codeSnippet: line.trim(),
          ruleId: 'js-xss-html',
          ...synth,
        });
      }

      const secretAssign = line.match(/(?:const|let|var)\s+([A-Za-z_]*(?:api_?key|secret|token|password)[A-Za-z_]*)\s*=\s*['"]([^'"]{10,})['"]/i);
      if (secretAssign) {
        const msg = `Hardcoded credential detected in variable "${secretAssign[1]}".`;
        const synth = synthesizeFallbackFix('js-hardcoded-secret', rel, content, msg);
        findings.push({
          issueCode: `JS-SEC-SECRET-${idx + 1}`,
          title: `Hardcoded credential in ${rel}`,
          category: 'security',
          severity: 'Critical',
          filePath: rel,
          lineNumber: idx + 1,
          errorMessage: msg,
          codeSnippet: `${secretAssign[1]} = "[REDACTED_IN_SCAN]"`,
          ruleId: 'js-hardcoded-secret',
          ...synth,
        });
      }
    });
  }

  // Check missing environment variables against .env.example
  const envExamplePath = path.join(workspacePath, '.env.example');
  const documentedEnvVars = new Set<string>();
  if (fs.existsSync(envExamplePath)) {
    const envLines = fs.readFileSync(envExamplePath, 'utf8').split(/\r?\n/);
    for (const l of envLines) {
      const m = l.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (m) documentedEnvVars.add(m[1]);
    }
  }
  const missingDocEnv = [...referencedEnvVars].filter((v) => !documentedEnvVars.has(v));
  if (missingDocEnv.length > 0 && referencedEnvVars.size > 0) {
    const msg = `Referenced environment variables missing from .env.example: ${missingDocEnv.join(', ')}`;
    const synth = synthesizeFallbackFix('missing-env-example-key', '.env.example', '', msg);
    findings.push({
      issueCode: 'CFG-ENV-MISSING',
      title: 'Undocumented required environment variables',
      category: 'configuration',
      severity: 'Medium',
      filePath: '.env.example',
      lineNumber: 1,
      errorMessage: msg,
      codeSnippet: missingDocEnv.map((v) => `${v}=`).join('\n'),
      ruleId: 'missing-env-example-key',
      ...synth,
    });
  }

  return {
    languages: [...langSet],
    frameworks: [...frameworkSet],
    packageManagers: [...pkgManagerSet],
    buildCommands: [...buildCommands],
    testCommands: [...testCommands],
    dependencies: dependencies.slice(0, 100),
    folderSummary: {
      totalFiles: files.length,
      directories: directories.slice(0, 30),
      keyFiles: files.slice(0, 40),
    },
    referencedEnvVars: [...referencedEnvVars],
    findings,
  };
}
