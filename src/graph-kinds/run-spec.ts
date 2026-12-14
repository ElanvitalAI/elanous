import type { NodeKindEgressPolicy, NodeKindRun } from './node-kind-types.js';

/** Plugin kind name: lowercase segments separated by single hyphens. */
export const NODE_KIND_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const NODE_SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CFT_METHOD_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EGRESS_HOST_PATTERN = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::[1-9]\d{0,4})?$/;

function isSafeRelativeCodeFile(file: unknown): file is string {
  if (typeof file !== 'string') return false;
  const trimmed = file.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:/u.test(trimmed)) return false;
  const parts = trimmed.replaceAll('\\', '/').split('/');
  return parts.length > 0 && parts.every((seg) => seg !== '..');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isNodeKindEgressPolicy(policy: NodeKindEgressPolicy): boolean {
  if (!isPlainRecord(policy) || !Array.isArray(policy.hosts)) return false;
  return policy.hosts.every((host) => typeof host === 'string' && EGRESS_HOST_PATTERN.test(host.trim().toLowerCase()));
}

export function isNodeKindSecretsList(secrets: readonly string[]): boolean {
  if (!Array.isArray(secrets)) return false;
  return secrets.every((name) => typeof name === 'string' && NODE_SECRET_NAME.test(name));
}

export function isNodeKindRun(run: NodeKindRun): boolean {
  if (!isPlainRecord(run)) return false;
  const keys = Object.keys(run);
  if (keys.length !== 1) return false;
  if ('bash' in run) return typeof run.bash === 'string' && run.bash.trim().length > 0;
  if ('http' in run) {
    if (!isPlainRecord(run.http)) return false;
    const spec = run.http;
    const headersOk = spec.headers === undefined
      || (isPlainRecord(spec.headers) && Object.entries(spec.headers).every(([k, v]) => k.trim().length > 0 && typeof v === 'string'));
    const timeoutOk = spec.timeout_ms === undefined
      || (typeof spec.timeout_ms === 'number' && Number.isFinite(spec.timeout_ms) && spec.timeout_ms > 0);
    return typeof spec.method === 'string' && spec.method.trim().length > 0
      && typeof spec.url === 'string' && spec.url.trim().length > 0
      && (spec.body === undefined || typeof spec.body === 'string')
      && headersOk && timeoutOk;
  }
  if ('skill' in run) {
    return isPlainRecord(run.skill)
      && typeof run.skill.name === 'string' && run.skill.name.trim().length > 0
      && (run.skill.prompt === undefined || typeof run.skill.prompt === 'string');
  }
  if ('mcp' in run) {
    const spec = run.mcp;
    return isPlainRecord(spec)
      && typeof spec.server === 'string' && /^[a-z0-9_-]+$/.test(spec.server)
      && typeof spec.tool === 'string' && /^[a-z0-9_-]+$/.test(spec.tool)
      && (spec.args === undefined || isPlainRecord(spec.args));
  }
  if ('cft' in run) {
    const spec = run.cft;
    return isPlainRecord(spec)
      && typeof spec.method === 'string' && CFT_METHOD_NAME.test(spec.method)
      && (spec.config === undefined || isPlainRecord(spec.config));
  }
  if ('code' in run) {
    const spec = run.code as unknown;
    if ('prompt' in run || !spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
    const rec = spec as Record<string, unknown>;
    const allowed = new Set(['lang', 'file', 'timeoutMs', 'egress']);
    if (Object.keys(rec).some((k) => !allowed.has(k))) return false;
    if (rec.lang !== 'javascript' && rec.lang !== 'typescript' && rec.lang !== 'python') return false;
    if (!isSafeRelativeCodeFile(rec.file)) return false;
    if (rec.timeoutMs !== undefined && (typeof rec.timeoutMs !== 'number' || !Number.isSafeInteger(rec.timeoutMs) || rec.timeoutMs <= 0)) return false;
    if (rec.egress !== undefined) {
      const hostRe = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
      if (!Array.isArray(rec.egress) || !rec.egress.every((h) => typeof h === 'string' && hostRe.test(h))) return false;
    }
    return true;
  }
  if ('kit' in run) {
    const spec = run.kit;
    return isPlainRecord(spec)
      && typeof spec.name === 'string' && NODE_KIND_NAME.test(spec.name)
      && (spec.action === undefined || (typeof spec.action === 'string' && /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(spec.action)));
  }
  return false;
}
