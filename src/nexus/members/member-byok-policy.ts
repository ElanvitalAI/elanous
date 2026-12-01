// MEMBER-BYOK-KEYS (내부 문서 `ENTERPRISE-SPACE` D8 · §7):
// Loads operational bounds from graphs/policies/member-byok.yaml (YAML-first policy pack).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export interface MemberByokPolicy {
  readonly proxyTimeoutMs: number;
  readonly maxJsonBodyBytes: number;
  readonly maxSecretChars: number;
  readonly maxLabelChars: number;
  readonly defaultAuditRows: number;
  readonly maxAuditRows: number;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const policyPath = resolve(repoRoot, 'graphs', 'policies', 'member-byok.yaml');

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

let cached: MemberByokPolicy | undefined;

export function readMemberByokPolicy(filePath: string = policyPath): MemberByokPolicy {
  if (filePath === policyPath && cached) return cached;
  let parsed: Record<string, unknown> = {};
  try {
    const raw: unknown = parseYaml(readFileSync(filePath, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    // Fallback below keeps isolated packaged binaries functional if YAML path differs.
  }
  const resolved: MemberByokPolicy = {
    proxyTimeoutMs: positiveInt(parsed.proxyTimeoutMs, 30_000), // Source: 내부 문서 `ENTERPRISE-SPACE` §3j
    maxJsonBodyBytes: positiveInt(parsed.maxJsonBodyBytes, 1_048_576), // Source: 내부 문서 `ENTERPRISE-SPACE` §7
    maxSecretChars: positiveInt(parsed.maxSecretChars, 4096), // Source: 내부 문서 `ENTERPRISE-SPACE` §7
    maxLabelChars: positiveInt(parsed.maxLabelChars, 64), // Source: 내부 문서 `ENTERPRISE-SPACE` §7
    defaultAuditRows: positiveInt(parsed.defaultAuditRows, 50), // Source: 내부 문서 `ENTERPRISE-SPACE` §7
    maxAuditRows: positiveInt(parsed.maxAuditRows, 200), // Source: 내부 문서 `ENTERPRISE-SPACE` §7
  };
  if (filePath === policyPath) cached = resolved;
  return resolved;
}
