// Observe: fixed receipt or bounded failure. Judge: ledger ownership and relay enrollment.
// Recover: deadline aborts the transport; expired work is never moved to another member.
import { statfs } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import type { HostFact } from '../resource-facts/types.js';
import { queueOfficeWork, OfficeRefused, type OfficeTransport } from './spot-work.js';

export type OfficeReply = { ok: true; data: { appVersion: string; freeDiskBytes: number } } |
  { ok: false; code: 'member-offline' | 'timeout' | 'refused'; reason: string };
const failure = (code: 'member-offline' | 'timeout' | 'refused'): OfficeReply => ({ ok: false, code,
  reason: { 'member-offline': 'The office member is unavailable.', timeout: 'The office check deadline elapsed.',
    refused: 'The office check was refused.' }[code] });
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function officePolicy() {
  const p = parse(readFileSync(join(policiesDir(), 'compute-grant.yaml'), 'utf8')).worker?.office_check;
  const read = (key: string, max: number) => {
    if (!Number.isSafeInteger(p?.[key]) || p[key] <= 0) throw Error('Invalid office policy');
    return Math.max(1, Math.min(p[key], max));
  };
  return { timeout: read('timeout_ms', 300000), poll: read('poll_ms', 5000), versionChars: read('version_chars', 1024) };
}
export function validOfficeStep(step: unknown): step is { verb: 'status'; params: Record<string, never> } {
  return object(step) && Object.keys(step).length === 2 && step.verb === 'status' &&
    object(step.params) && Object.keys(step.params).length === 0;
}
function validData(data: unknown): data is Extract<OfficeReply, { ok: true }>['data'] {
  return object(data) && Object.keys(data).length === 2 && typeof data.appVersion === 'string' &&
    /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(data.appVersion) && data.appVersion.length <= officePolicy().versionChars &&
    Number.isSafeInteger(data.freeDiskBytes) && Number(data.freeDiskBytes) >= 0;
}
export interface OfficeLocal {
  platform: NodeJS.Platform;
  probe(): Promise<{ appVersion: string; freeDiskBytes: number }>;
}
const local: OfficeLocal = { platform: process.platform, async probe() {
  const disk = await statfs(process.cwd());
  const appVersion: string = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;
  return { appVersion, freeDiskBytes: disk.bavail * disk.bsize };
} };
export async function runLocalOfficeCheck(step: unknown, signal: AbortSignal, deps = local): Promise<OfficeReply> {
  if (!validOfficeStep(step) || deps.platform !== 'win32' || signal.aborted) return failure('refused');
  try {
    const data = await deps.probe();
    if (signal.aborted) return failure('timeout');
    return validData(data) ? { ok: true, data } : failure('refused');
  } catch { return failure('refused'); }
}
export async function runOfficeMemberCheck(host: string, verb: string, params: Record<string, unknown>,
  timeoutMs: number, signal: AbortSignal, deps?: {
    facts?: () => readonly HostFact[] | Promise<readonly HostFact[]>;
    transport?: OfficeTransport;
  }): Promise<OfficeReply> {
  if (!validOfficeStep({ verb, params }) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || signal.aborted)
    return failure('refused');
  const p = officePolicy(), budget = Math.min(timeoutMs, p.timeout), controller = new AbortController();
  const deadline = Date.now() + budget;
  let finish!: (value: OfficeReply) => void;
  const stopped = new Promise<OfficeReply>(resolve => { finish = resolve; });
  const stop = (code: 'timeout' | 'refused') => { controller.abort(); finish(failure(code)); };
  const timer = setTimeout(() => stop('timeout'), budget);
  const abort = () => stop('refused');
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const work = async (): Promise<OfficeReply> => {
    try {
      const hosts = deps?.facts ? await deps.facts() :
        (await import('../resource-facts/facts.js')).resourceFacts({ fresh: true }).hosts;
      controller.signal.throwIfAborted();
      const member = hosts.find(row => row.host === host);
      if (!member || member.source !== 'ledger' || member.preemptible || member.hq ||
        !['os:windows', 'billing:owned'].every(tag => member.tags?.includes(tag))) return failure('refused');
      if (member.registryHealth !== 'ready' || member.health === 'unhealthy' || member.health === 'reserved') return failure('member-offline');
      const reply = await queueOfficeWork(host, { verb, params }, Math.max(1, deadline - Date.now()), p.poll, controller.signal, deps?.transport);
      if (!object(reply)) return failure('refused');
      if (reply.ok === true && validData(reply.data)) return { ok: true, data: reply.data };
      return failure('refused');
    } catch (error) { return failure(controller.signal.aborted ? 'timeout' : error instanceof OfficeRefused ? 'refused' : 'member-offline'); }
  };
  try { return await Promise.race([stopped, work()]); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort); controller.abort(); }
}
