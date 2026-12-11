import fs from 'node:fs';
import path from 'node:path';
import { infraEventBus } from '../core/eventBus';
import {
  isPathIgnoredByRules,
  listWorkspaceFiles,
  loadWorkspaceIgnoreRules,
  resolveSafeWorkspacePath,
} from '../executionEngine';
import { redactSecrets } from '../safetyEngine';

export type SecuritySeverity = 'critical' | 'high' | 'medium' | 'low';

export interface SecurityFinding {
  id: string;
  severity: SecuritySeverity;
  file: string;
  line: number;
  category:
    | 'hardcoded_secret'
    | 'high_entropy_token'
    | 'env_exposure'
    | 'sql_injection'
    | 'xss_sink'
    | 'path_traversal'
    | 'insecure_deserialization'
    | 'auth_weakness'
    | 'dependency_risk';
  evidence: string;
  riskExplanation: string;
  remediation: string;
  validationStatus: 'unverified' | 'confirmed';
}

export function computeShannonEntropy(str: string): number {
  if (!str || str.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) freq.set(ch, (freq.get(ch) || 0) + 1);
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return Number(entropy.toFixed(3));
}

function maskToken(raw: string): string {
  if (raw.length <= 8) return '[REDACTED_SECRET]';
  return `${raw.slice(0, 4)}***[REDACTED]***${raw.slice(-2)}`;
}

const SECRET_PATTERNS: Array<{ name: string; regex: RegExp; severity: SecuritySeverity }> = [
  { name: 'Google API Key', regex: /AIza[0-9A-Za-z\-_]{24,}/g, severity: 'critical' },
  { name: 'OpenAI/Anthropic Secret Key', regex: /sk-(?:ant-|proj-|live-)?[0-9A-Za-z\-_]{20,}/g, severity: 'critical' },
  { name: 'GitHub PAT', regex: /(?:ghp|gho|ghu|github_pat)_[0-9A-Za-z_]{20,}/g, severity: 'critical' },
  { name: 'AWS Access Key', regex: /AKIA[0-9A-Z]{16}/g, severity: 'critical' },
  { name: 'Private Key Block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, severity: 'critical' },
];

export function scanFileContentSecurity(relPath: string, content: string): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const lines = content.split(/\r?\n/);
  const base = path.basename(relPath).toLowerCase();
  const isEnvFile = base === '.env' || (base.startsWith('.env.') && !base.endsWith('.example'));

  const add = (f: Omit<SecurityFinding, 'id'>) => {
    findings.push({
      ...f,
      id: `sec_${findings.length + 1}_${relPath.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 20)}`,
      evidence: redactSecrets(f.evidence).slice(0, 160),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    // 1. Known secret patterns
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      const m = pat.regex.exec(line);
      if (m) {
        add({
          severity: pat.severity,
          file: relPath,
          line: lineNo,
          category: 'hardcoded_secret',
          evidence: `${pat.name}: ${maskToken(m[0])}`,
          riskExplanation: `Detected hardcoded ${pat.name} in source/config.`,
          remediation: 'Move credential to server-side environment variables and rotate the exposed key immediately.',
          validationStatus: 'confirmed',
        });
      }
    }

    // 2. .env assignments with live-looking values
    if (isEnvFile && /^[A-Z0-9_]+=(?!your_|placeholder|changeme|\s*$).{8,}/i.test(line)) {
      const [keyName, val] = line.split('=', 2);
      if (/KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL/i.test(keyName)) {
        add({
          severity: 'high',
          file: relPath,
          line: lineNo,
          category: 'env_exposure',
          evidence: `${keyName}=${maskToken(val || '')}`,
          riskExplanation: 'Sensitive environment variable stored inside plaintext workspace .env file.',
          remediation: 'Keep real secrets outside committed workspace files; document only placeholders in .env.example.',
          validationStatus: 'confirmed',
        });
      }
    }

    // 3. Shannon entropy scan on quoted/assigned literals
    const literalMatches = line.matchAll(/(?:api_?key|secret|token|password|auth)\s*[:=]\s*['"]([A-Za-z0-9+/_=-]{20,})['"]/gi);
    for (const lm of literalMatches) {
      const tokenVal = lm[1];
      const entropy = computeShannonEntropy(tokenVal);
      if (entropy >= 3.8 && !/placeholder|example|test_dummy/i.test(tokenVal)) {
        add({
          severity: 'high',
          file: relPath,
          line: lineNo,
          category: 'high_entropy_token',
          evidence: `High-entropy string (H=${entropy}): ${maskToken(tokenVal)}`,
          riskExplanation: 'Potential hardcoded credential identified via Shannon entropy analysis.',
          remediation: 'Load secret via process.env or secret manager.',
          validationStatus: 'confirmed',
        });
      }
    }

    // 4. SQL Injection static detection
    if (
      /(SELECT|INSERT|UPDATE|DELETE)\s+.*\$\{[^}]+\}|`[^`]*(?:SELECT|INSERT|UPDATE|DELETE)[^`]*\$\{/i.test(line) ||
      /\.query\(\s*['"`](?:SELECT|INSERT|UPDATE|DELETE)[^'"`]*['"`]\s*\+/i.test(line)
    ) {
      add({
        severity: 'high',
        file: relPath,
        line: lineNo,
        category: 'sql_injection',
        evidence: line.trim(),
        riskExplanation: 'Dynamic string interpolation inside SQL query exposes SQL injection vectors.',
        remediation: 'Use parameterized queries ($1, ?) or typed ORM query builders.',
        validationStatus: 'confirmed',
      });
    }

    // 5. XSS detection
    if (/dangerouslySetInnerHTML|\.innerHTML\s*=|document\.write\(/i.test(line)) {
      add({
        severity: 'medium',
        file: relPath,
        line: lineNo,
        category: 'xss_sink',
        evidence: line.trim(),
        riskExplanation: 'Direct raw HTML insertion sink may lead to Cross-Site Scripting (XSS) if fed untrusted input.',
        remediation: 'Render via safe framework bindings or sanitize with strict DOMPurify allowlist.',
        validationStatus: 'confirmed',
      });
    }

    // 6. Path Traversal detection
    if (/(?:fs\.readFile|fs\.writeFile|path\.join|path\.resolve)\([^)]*(?:req\.query|req\.params|req\.body)/i.test(line)) {
      add({
        severity: 'high',
        file: relPath,
        line: lineNo,
        category: 'path_traversal',
        evidence: line.trim(),
        riskExplanation: 'User request input passed directly into filesystem path construction.',
        remediation: 'Resolve realpath and verify strict workspace root prefix containment.',
        validationStatus: 'confirmed',
      });
    }

    // 7. Insecure Deserialization / Dynamic Code Exec
    if (/(?:pickle\.loads|yaml\.load\((?!.*Loader\s*=\s*yaml\.SafeLoader)|ObjectInputStream|eval\(|new Function\()/i.test(line)) {
      add({
        severity: 'high',
        file: relPath,
        line: lineNo,
        category: 'insecure_deserialization',
        evidence: line.trim(),
        riskExplanation: 'Unsafe dynamic deserialization or code evaluation allows arbitrary code execution.',
        remediation: 'Replace with JSON.parse, yaml.safe_load, or schema-validated parsers.',
        validationStatus: 'confirmed',
      });
    }

    // 8. Authentication / Authorization Weaknesses
    if (/Access-Control-Allow-Origin['":\s]+\*/i.test(line) && /credentials\s*[:=]\s*true/i.test(content)) {
      add({
        severity: 'high',
        file: relPath,
        line: lineNo,
        category: 'auth_weakness',
        evidence: line.trim(),
        riskExplanation: 'Wildcard CORS combined with credentials allows cross-origin token abuse.',
        remediation: 'Enforce explicit origin allowlist matching ALLOWED_ORIGIN.',
        validationStatus: 'confirmed',
      });
    }
  }

  // Dependency manifest check for package.json
  if (base === 'package.json') {
    try {
      const pkg = JSON.parse(content);
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      for (const [depName, ver] of Object.entries(allDeps)) {
        const verStr = String(ver || '');
        if (verStr === '*' || verStr === 'latest') {
          add({
            severity: 'medium',
            file: relPath,
            line: 1,
            category: 'dependency_risk',
            evidence: `${depName}: ${verStr}`,
            riskExplanation: 'Unpinned wildcard/"latest" dependency version breaks deterministic builds and introduces supply-chain risk.',
            remediation: `Pin "${depName}" to an explicit semver range and lockfile.`,
            validationStatus: 'confirmed',
          });
        }
        if (/^(event-stream|ua-parser-js)$/i.test(depName)) {
          add({
            severity: 'low',
            file: relPath,
            line: 1,
            category: 'dependency_risk',
            evidence: `${depName}: ${verStr}`,
            riskExplanation: `Package "${depName}" has historical supply-chain advisories; verify exact safe version.`,
            remediation: 'Run npm audit and verify package checksums in lockfile.',
            validationStatus: 'unverified',
          });
        }
      }
    } catch {}
  }

  return findings;
}

export async function runWorkspaceSecurityScan(params: {
  uid: string;
  workspaceId?: string;
}): Promise<{
  scannedFiles: number;
  summary: Record<SecuritySeverity, number>;
  findings: SecurityFinding[];
}> {
  const workspaceId = params.workspaceId || 'default';
  const ignoreRules = loadWorkspaceIgnoreRules(params.uid, workspaceId);
  const files = listWorkspaceFiles(params.uid, workspaceId).filter((f) => !f.isDirectory);
  const findings: SecurityFinding[] = [];
  let scannedFiles = 0;

  for (const f of files) {
    if (f.size > 512 * 1024) continue;
    // Note: intentionally scan .env files even if in .gitignore
    const isEnv = path.basename(f.path).startsWith('.env');
    if (!isEnv && isPathIgnoredByRules(f.path, ignoreRules)) continue;

    try {
      const full = resolveSafeWorkspacePath(params.uid, workspaceId, f.path);
      const raw = fs.readFileSync(full, 'utf-8');
      if (raw.includes('\0')) continue;
      scannedFiles += 1;
      findings.push(...scanFileContentSecurity(f.path, raw));
    } catch {}
  }

  const summary: Record<SecuritySeverity, number> = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    low: findings.filter((f) => f.severity === 'low').length,
  };

  await infraEventBus.publish({
    domain: 'security.scanner',
    eventType: 'security.scan.completed',
    uid: params.uid,
    workspaceId,
    payload: { scannedFiles, summary },
  });

  return { scannedFiles, summary, findings: findings.slice(0, 150) };
}
