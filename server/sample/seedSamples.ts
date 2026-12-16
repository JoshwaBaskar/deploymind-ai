import fs from 'node:fs';
import path from 'node:path';
import { db, workspaceRoot } from '../db/database.ts';
import { runProjectAnalysisPipeline } from '../agents/orchestrator.ts';

export function ensureSampleProjectsOnDisk(): { pySampleDir: string; nodeSampleDir: string } {
  const samplesBase = path.resolve(process.cwd(), 'sample-projects');
  const pySampleDir = path.join(samplesBase, 'python-billing-service');
  const nodeSampleDir = path.join(samplesBase, 'node-webhook-worker');

  if (!fs.existsSync(pySampleDir)) {
    fs.mkdirSync(path.join(pySampleDir, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(pySampleDir, 'requirements.txt'),
      ['fastapi==0.115.0', 'uvicorn==0.32.0', 'pydantic==2.9.2', 'pytest==8.3.3'].join('\n')
    );
    fs.writeFileSync(
      path.join(pySampleDir, '.env.example'),
      ['DATABASE_URL=sqlite:///./billing.db', 'PORT=8000'].join('\n')
    );
    fs.writeFileSync(
      path.join(pySampleDir, 'Dockerfile'),
      [
        'FROM python:3.11-slim',
        'WORKDIR /app',
        'COPY requirements.txt .',
        'RUN pip install --no-cache-dir -r requirements.txt',
        'COPY . .',
        'CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(pySampleDir, 'render.yaml'),
      [
        'services:',
        '  - type: web',
        '    name: billing-service',
        '    runtime: python',
        '    buildCommand: pip install -r requirements.txt',
        '    startCommand: uvicorn app:app --host 0.0.0.0 --port $PORT',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(pySampleDir, 'runner.py'),
      [
        'import os',
        'import subprocess',
        '',
        'STRIPE_WEBHOOK_SECRET = os.environ.get("STRIPE_WEBHOOK_SECRET", "")',
        '',
        'def compute_invoice_total(amount_cents: int, tax_rate: float) -> int:',
        '    return round(amount_cents * (1.0 + tax_rate))',
        '',
        'def run_diagnostics(target: str) -> str:',
        '    try:',
        '        res = subprocess.run(["echo", target], capture_output=True, text=True, shell=True)',
        '        return res.stdout.strip()',
        '    except:',
        '        return "error"',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(pySampleDir, 'tests', 'test_runner.py'),
      [
        'import unittest',
        'from runner import compute_invoice_total',
        '',
        'class TestBillingRunner(unittest.TestCase):',
        '    def test_invoice_total(self):',
        '        self.assertEqual(compute_invoice_total(1000, 0.1), 1100)',
        '',
        'if __name__ == "__main__":',
        '    unittest.main()',
      ].join('\n')
    );
  }

  if (!fs.existsSync(nodeSampleDir)) {
    fs.mkdirSync(nodeSampleDir, { recursive: true });
    fs.writeFileSync(
      path.join(nodeSampleDir, 'package.json'),
      JSON.stringify(
        {
          name: 'node-webhook-worker',
          version: '1.0.0',
          type: 'module',
          scripts: {
            build: 'node --check index.js',
            test: 'node --test',
          },
          dependencies: {
            express: '^4.21.2',
          },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(nodeSampleDir, 'vercel.json'),
      JSON.stringify(
        {
          version: 2,
          buildCommand: 'npm run build',
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(nodeSampleDir, '.env.example'),
      'PORT=3001\n'
    );
    fs.writeFileSync(
      path.join(nodeSampleDir, 'index.js'),
      [
        'export function parseWebhookPayload(rawJson) {',
        '  const secret = process.env.WEBHOOK_SIGNING_SECRET;',
        '  if (!secret) {',
        '    return { ok: false, reason: "Missing secret" };',
        '  }',
        '  return eval("(" + rawJson + ")");',
        '}',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(nodeSampleDir, 'index.test.js'),
      [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { parseWebhookPayload } from "./index.js";',
        '',
        'test("parseWebhookPayload handles valid json when secret is set", () => {',
        '  process.env.WEBHOOK_SIGNING_SECRET = "sample_test_val";',
        '  const result = parseWebhookPayload(\'{"event":"deploy"}\');',
        '  assert.equal(result.event, "deploy");',
        '});',
      ].join('\n')
    );
  }

  return { pySampleDir, nodeSampleDir };
}

function copyDirRecursive(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export async function provisionSampleProjectsForUser(userId: number): Promise<void> {
  const existing = db
    .prepare('SELECT COUNT(*) AS cnt FROM projects WHERE user_id = ?')
    .get(userId) as { cnt: number };
  if (existing.cnt > 0) return;

  const { pySampleDir, nodeSampleDir } = ensureSampleProjectsOnDisk();

  const samples = [
    {
      name: 'Sample · Python Billing Service',
      description: 'Demonstration Python service containing real AST security findings (shell=True, bare except) and Render/Docker configs.',
      srcDir: pySampleDir,
    },
    {
      name: 'Sample · Node Webhook Worker',
      description: 'Demonstration Node.js worker with unsafe eval(), missing .env.example keys, and Vercel config.',
      srcDir: nodeSampleDir,
    },
  ];

  for (const sample of samples) {
    const destDir = path.join(workspaceRoot, `user_${userId}`, `sample_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
    copyDirRecursive(sample.srcDir, destDir);

    const res = db
      .prepare(
        `INSERT INTO projects (user_id, name, description, source_type, workspace_path, default_branch, status)
         VALUES (?, ?, ?, 'sample', ?, 'main', 'ready')`
      )
      .run(userId, sample.name, sample.description, destDir);

    const projectId = Number(res.lastInsertRowid);
    await runProjectAnalysisPipeline(projectId, userId);
  }
}
