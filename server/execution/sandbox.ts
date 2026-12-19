import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { redactSecrets, resolveSafePath } from '../security/guardrails.ts';

const execFileAsync = promisify(execFile);

export interface SandboxCommandResult {
  command: string;
  exitCode: number;
  passed: boolean;
  executed: boolean;
  stdout: string;
  stderr: string;
  durationMs: number;
}

/**
 * Returns true ONLY when local test script execution is explicitly opted in AND we are NOT in production.
 * Arbitrary repository test scripts (unittest / node --test) execute untrusted code and must NOT run on
 * the main application server without a genuine isolated container/microVM sandbox.
 */
export function isLocalTestExecutionAllowed(): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    process.env.DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION === 'true'
  );
}

export function createUnifiedDiff(filePath: string, original: string, proposed: string): string {
  const origLines = original.split(/\r?\n/);
  const propLines = proposed.split(/\r?\n/);
  const maxLen = Math.max(origLines.length, propLines.length);
  const diffLines: string[] = [`--- a/${filePath}`, `+++ b/${filePath}`];

  let inHunk = false;
  for (let i = 0; i < maxLen; i++) {
    const a = origLines[i];
    const b = propLines[i];
    if (a !== b) {
      if (!inHunk) {
        diffLines.push(`@@ -${i + 1} +${i + 1} @@`);
        inHunk = true;
      }
      if (a !== undefined) diffLines.push(`-${a}`);
      if (b !== undefined) diffLines.push(`+${b}`);
    } else if (inHunk) {
      diffLines.push(` ${a}`);
      inHunk = false;
    }
  }
  return diffLines.join('\n');
}

function getSafeGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    GIT_AUTHOR_NAME: 'DeployMind Agent',
    GIT_AUTHOR_EMAIL: 'agent@deploymind.local',
    GIT_COMMITTER_NAME: 'DeployMind Agent',
    GIT_COMMITTER_EMAIL: 'agent@deploymind.local',
  };
}

export async function ensureGitRepoAndBranch(
  workspacePath: string,
  branchName: string,
  preferredBaseBranch = 'main'
): Promise<{ ok: boolean; commitSha: string | null; baseBranch: string; gitNotes: string }> {
  const gitDir = path.join(workspacePath, '.git');
  const safeEnv = getSafeGitEnv();

  try {
    if (!fs.existsSync(gitDir)) {
      await execFileAsync('git', ['init', '-b', preferredBaseBranch], {
        cwd: workspacePath,
        env: safeEnv,
      });
      await execFileAsync('git', ['add', '-A'], { cwd: workspacePath, env: safeEnv });
      await execFileAsync('git', ['commit', '-m', 'Initial workspace snapshot', '--allow-empty'], {
        cwd: workspacePath,
        env: safeEnv,
      });
    }

    const { stdout: currentRef } = await execFileAsync(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: workspacePath, env: safeEnv }
    );
    const activeBase = currentRef.trim() && currentRef.trim() !== 'HEAD' ? currentRef.trim() : preferredBaseBranch;

    // Never directly modify main/master — always switch to an isolated repair branch
    await execFileAsync('git', ['checkout', '-B', branchName], { cwd: workspacePath, env: safeEnv });
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: workspacePath,
      env: safeEnv,
    });
    return {
      ok: true,
      commitSha: stdout.trim(),
      baseBranch: activeBase,
      gitNotes: `Isolated repair branch "${branchName}" active (base: ${activeBase}).`,
    };
  } catch (err) {
    return {
      ok: false,
      commitSha: null,
      baseBranch: preferredBaseBranch,
      gitNotes: `Git branch isolation error: ${err instanceof Error ? err.message : 'git unavailable'}`,
    };
  }
}

export async function commitRepairToBranch(
  workspacePath: string,
  branchName: string,
  files: Array<{ filePath: string; proposedContent: string }>,
  commitMessage: string,
  preferredBaseBranch = 'main'
): Promise<{ commitSha: string | null; baseBranch: string; error?: string }> {
  const safeEnv = getSafeGitEnv();

  const branchState = await ensureGitRepoAndBranch(workspacePath, branchName, preferredBaseBranch);
  if (!branchState.ok) {
    return {
      commitSha: null,
      baseBranch: branchState.baseBranch,
      error: branchState.gitNotes,
    };
  }

  try {
    const safePaths: string[] = [];
    for (const file of files) {
      const safeFile = resolveSafePath(workspacePath, file.filePath);
      fs.mkdirSync(path.dirname(safeFile), { recursive: true });
      fs.writeFileSync(safeFile, file.proposedContent, 'utf8');
      safePaths.push(file.filePath);
    }

    await execFileAsync('git', ['add', '--', ...safePaths], {
      cwd: workspacePath,
      env: safeEnv,
    });
    await execFileAsync('git', ['commit', '-m', commitMessage, '--allow-empty'], {
      cwd: workspacePath,
      env: safeEnv,
    });
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: workspacePath,
      env: safeEnv,
    });
    return { commitSha: stdout.trim(), baseBranch: branchState.baseBranch };
  } catch (err) {
    return {
      commitSha: null,
      baseBranch: branchState.baseBranch,
      error: err instanceof Error ? err.message : 'Failed to commit repair',
    };
  }
}

/**
 * Runs verification checks on the repaired workspace.
 * - Safe static syntax verification (py_compile, node --check) runs without executing repo code.
 * - Untrusted repository test scripts (unittest, node --test) are DISABLED unless explicitly
 *   opted in outside production via DEPLOYMIND_ENABLE_LOCAL_TEST_EXECUTION=true.
 * - Never fakes a passing verification when no checks were executed.
 */
export async function runIsolatedVerification(
  workspacePath: string,
  targetFiles: string[]
): Promise<SandboxCommandResult[]> {
  const results: SandboxCommandResult[] = [];
  const pythonBin = process.platform === 'win32' ? 'python' : 'python3';

  // 1. Safe non-executing syntax checks
  for (const rel of targetFiles) {
    const abs = resolveSafePath(workspacePath, rel);
    if (!fs.existsSync(abs)) continue;

    if (rel.endsWith('.py')) {
      results.push(
        await runAllowlistedBinary(pythonBin, ['-m', 'py_compile', rel], workspacePath)
      );
    } else if (/\.(js|mjs|cjs)$/.test(rel)) {
      results.push(
        await runAllowlistedBinary('node', ['--check', rel], workspacePath)
      );
    }
  }

  // 2. Executable test suite detection
  const rootEntries = fs.existsSync(workspacePath) ? fs.readdirSync(workspacePath) : [];
  const hasPyTests =
    fs.existsSync(path.join(workspacePath, 'tests')) ||
    rootEntries.some((f) => f.startsWith('test_') && f.endsWith('.py'));
  const hasNodeTests = rootEntries.some((f) => /\.(test|spec)\.(js|mjs)$/.test(f));

  if (hasPyTests || hasNodeTests) {
    if (isLocalTestExecutionAllowed()) {
      if (hasPyTests) {
        results.push(
          await runAllowlistedBinary(
            pythonBin,
            ['-m', 'unittest', 'discover', '-s', '.', '-p', 'test_*.py'],
            workspacePath
          )
        );
      }
      if (hasNodeTests) {
        results.push(
          await runAllowlistedBinary('node', ['--test'], workspacePath)
        );
      }
    } else {
      // Honest reporting: do NOT execute untrusted scripts on host and do NOT claim verification passed.
      results.push({
        command: 'sandbox-test-execution',
        exitCode: -1,
        passed: false,
        executed: false,
        stdout: '',
        stderr:
          'Automated test execution is disabled because no isolated container/microVM sandbox is configured on this server. Static syntax analysis remains enabled. Run the repository test suite inside an isolated container or CI environment to verify runtime behavior.',
        durationMs: 0,
      });
    }
  }

  // Never claim verification passed if zero verification commands actually executed.
  if (results.length === 0) {
    results.push({
      command: 'verification-not-performed',
      exitCode: -1,
      passed: false,
      executed: false,
      stdout: '',
      stderr:
        'No applicable syntax or isolated test verification check was executed for the modified files. Manual or CI verification is required.',
      durationMs: 0,
    });
  }

  return results;
}

async function runAllowlistedBinary(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = Number(process.env.COMMAND_TIMEOUT_MS || 20000)
): Promise<SandboxCommandResult> {
  const start = Date.now();
  const cmdDisplay = `${bin} ${args.join(' ')}`;

  const sanitizedEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: cwd,
    PYTHONDONTWRITEBYTECODE: '1',
  };

  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      env: sanitizedEnv,
      shell: false,
    });

    return {
      command: cmdDisplay,
      exitCode: 0,
      passed: true,
      executed: true,
      stdout: redactSecrets(stdout || ''),
      stderr: redactSecrets(stderr || ''),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const e = err as {
      code?: number;
      stdout?: string;
      stderr?: string;
      message?: string;
    };

    return {
      command: cmdDisplay,
      exitCode: typeof e.code === 'number' ? e.code : 1,
      passed: false,
      executed: true,
      stdout: redactSecrets(e.stdout || ''),
      stderr: redactSecrets(e.stderr || e.message || 'Execution failed'),
      durationMs: Date.now() - start,
    };
  }
}
