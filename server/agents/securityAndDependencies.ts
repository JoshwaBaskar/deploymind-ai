import fs from 'node:fs';
import path from 'node:path';

export interface DependencyRiskItem {
  packageName: string;
  currentVersion: string;
  sourceFile: string;
  riskLevel: 'Critical' | 'High' | 'Medium' | 'Low' | 'None';
  advisoryId: string;
  issueSummary: string;
  upgradeRecommendation: string;
  upgradeRisk: 'Low' | 'Medium' | 'High';
  isOutdated: boolean;
}

interface KnownAdvisoryRule {
  ecosystem: 'npm' | 'pip';
  minSafe: [number, number, number];
  advisoryId: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  summary: string;
  recommended: string;
  upgradeRisk: 'Low' | 'Medium' | 'High';
}

const KNOWN_ADVISORIES: Record<string, KnownAdvisoryRule> = {
  axios: {
    ecosystem: 'npm',
    minSafe: [1, 7, 4],
    advisoryId: 'GHSA-8hc4-vh64-cxmj',
    severity: 'High',
    summary: 'Older axios 1.x/0.x builds have SSRF / CSRF header leakage advisories on redirects.',
    recommended: '^1.7.4 or ^1.22.0',
    upgradeRisk: 'Low',
  },
  express: {
    ecosystem: 'npm',
    minSafe: [4, 21, 0],
    advisoryId: 'GHSA-qw6h-vgh9-j6wx',
    severity: 'Medium',
    summary: 'Express versions prior to 4.21.0 are affected by open-redirect/XSS handling edge cases in res.redirect/serve-static.',
    recommended: '^4.21.2',
    upgradeRisk: 'Low',
  },
  lodash: {
    ecosystem: 'npm',
    minSafe: [4, 17, 21],
    advisoryId: 'CVE-2021-23337',
    severity: 'High',
    summary: 'Prototype pollution and command injection in template() on lodash < 4.17.21.',
    recommended: '^4.17.21',
    upgradeRisk: 'Low',
  },
  minimist: {
    ecosystem: 'npm',
    minSafe: [1, 2, 6],
    advisoryId: 'CVE-2021-44906',
    severity: 'Critical',
    summary: 'Prototype pollution in minimist < 1.2.6.',
    recommended: '^1.2.8',
    upgradeRisk: 'Low',
  },
  'adm-zip': {
    ecosystem: 'npm',
    minSafe: [0, 5, 16],
    advisoryId: 'CVE-2018-1002204',
    severity: 'High',
    summary: 'Zip Slip archive traversal fixed in modern adm-zip releases.',
    recommended: '^0.6.1',
    upgradeRisk: 'Medium',
  },
  django: {
    ecosystem: 'pip',
    minSafe: [4, 2, 16],
    advisoryId: 'CVE-2024-45231',
    severity: 'High',
    summary: 'Older Django branches contain SQL/DoS security advisories.',
    recommended: '>=4.2.16,<5.2',
    upgradeRisk: 'Medium',
  },
  flask: {
    ecosystem: 'pip',
    minSafe: [3, 0, 0],
    advisoryId: 'GHSA-m2qf-hxjv-5gpq',
    severity: 'Medium',
    summary: 'Flask < 3.0 relies on legacy Werkzeug defaults with session Vary: Cookie edge cases.',
    recommended: '>=3.0.3,<4.0',
    upgradeRisk: 'Medium',
  },
  pyyaml: {
    ecosystem: 'pip',
    minSafe: [6, 0, 1],
    advisoryId: 'CVE-2020-14343',
    severity: 'Critical',
    summary: 'PyYAML < 6.0 exposes unsafe arbitrary object deserialization if yaml.load is misused.',
    recommended: '>=6.0.1',
    upgradeRisk: 'Medium',
  },
  requests: {
    ecosystem: 'pip',
    minSafe: [2, 32, 0],
    advisoryId: 'CVE-2024-35195',
    severity: 'Medium',
    summary: 'Requests < 2.32.0 may reuse TLS verification settings across Session redirects.',
    recommended: '>=2.32.3',
    upgradeRisk: 'Low',
  },
  urllib3: {
    ecosystem: 'pip',
    minSafe: [2, 2, 2],
    advisoryId: 'CVE-2024-37891',
    severity: 'Medium',
    summary: 'urllib3 < 2.2.2 did not strip Proxy-Authorization headers across cross-origin redirects.',
    recommended: '>=2.2.2',
    upgradeRisk: 'Medium',
  },
  jinja2: {
    ecosystem: 'pip',
    minSafe: [3, 1, 4],
    advisoryId: 'CVE-2024-34064',
    severity: 'Medium',
    summary: 'Jinja2 < 3.1.4 htmlattr filter XSS vulnerability.',
    recommended: '>=3.1.4',
    upgradeRisk: 'Low',
  },
};

function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = raw.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)];
}

function isTupleLower(a: [number, number, number], b: [number, number, number]): boolean {
  if (a[0] !== b[0]) return a[0] < b[0];
  if (a[1] !== b[1]) return a[1] < b[1];
  return a[2] < b[2];
}

/**
 * Agent 8: Dependency Intelligence Agent
 * Inspects package.json, lockfiles, and requirements.txt, audits against known advisories
 * and version pinning best practices without performing unverified automatic upgrades.
 */
export function analyzeDependencyIntelligence(
  workspacePath: string,
  dependencies: Array<{ name: string; version: string; source: string; dev: boolean }>
): {
  items: DependencyRiskItem[];
  lockfilePresent: boolean;
  lockfilesDetected: string[];
  summary: string;
} {
  const lockCandidates = ['package-lock.json', 'bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock', 'poetry.lock', 'Pipfile.lock'];
  const lockfilesDetected = lockCandidates.filter((lf) => fs.existsSync(path.join(workspacePath, lf)));
  const lockfilePresent = lockfilesDetected.length > 0;

  const items: DependencyRiskItem[] = [];

  for (const dep of dependencies) {
    const key = dep.name.toLowerCase();
    const ecosystem: 'npm' | 'pip' = dep.source === 'requirements.txt' ? 'pip' : 'npm';
    const rule = KNOWN_ADVISORIES[key];
    const parsed = parseSemverTuple(dep.version);

    if (dep.version === '*' || dep.version === 'latest' || dep.version === 'unpinned') {
      items.push({
        packageName: dep.name,
        currentVersion: dep.version,
        sourceFile: dep.source,
        riskLevel: 'Medium',
        advisoryId: 'POLICY-UNPINNED',
        issueSummary: `Unpinned dependency "${dep.name}" (${dep.version}) permits silent breaking or compromised upstream updates.`,
        upgradeRecommendation: 'Pin an explicit tested semver range and commit a lockfile.',
        upgradeRisk: 'Medium',
        isOutdated: false,
      });
      continue;
    }

    if (rule && rule.ecosystem === ecosystem && parsed && isTupleLower(parsed, rule.minSafe)) {
      const majorJump = parsed[0] < rule.minSafe[0];
      items.push({
        packageName: dep.name,
        currentVersion: dep.version,
        sourceFile: dep.source,
        riskLevel: rule.severity,
        advisoryId: rule.advisoryId,
        issueSummary: rule.summary,
        upgradeRecommendation: `Upgrade ${dep.name} to ${rule.recommended} and verify tests before merging.`,
        upgradeRisk: majorJump ? 'High' : rule.upgradeRisk,
        isOutdated: true,
      });
      continue;
    }

    items.push({
      packageName: dep.name,
      currentVersion: dep.version,
      sourceFile: dep.source,
      riskLevel: 'None',
      advisoryId: '',
      issueSummary: 'No known vulnerability in bundled security database.',
      upgradeRecommendation: 'Keep lockfile synchronized and run scheduled dependency audits.',
      upgradeRisk: 'Low',
      isOutdated: false,
    });
  }

  const vulnerableCount = items.filter((i) => i.riskLevel !== 'None').length;
  const summary =
    dependencies.length === 0
      ? 'No dependency manifests found in workspace.'
      : `Audited ${dependencies.length} package(s) across ${lockfilePresent ? lockfilesDetected.join(', ') : 'manifest files (no lockfile detected)'}; found ${vulnerableCount} risk item(s).`;

  return {
    items,
    lockfilePresent,
    lockfilesDetected,
    summary,
  };
}
