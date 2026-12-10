import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SHA40 } from '../smart-merge/delta.js';
import type { PrFacts } from '../../judge-butler/done-when.js';

export interface PrFactsInput {
  pr: number;
  head: string;
  old: string | null;
  policyHash: string;
  build: string;
  main: string;
}

export interface ImmutablePrFacts {
  ownChangeOk: boolean;
  ownScenes?: readonly string[];
  diffScenes?: readonly string[];
  receiptDelta?: NonNullable<PrFacts['receiptDelta']>;
}

export interface PrFactsEnvelope extends PrFactsInput {
  schema: 1;
  kind: 'pr-facts';
  inputFp: string;
  host: string;
  jobKey: string;
  attempt: number;
  result: ImmutablePrFacts;
  reasons: string[];
  at: string;
}

const digest = (data: string): string => createHash('sha256').update(data).digest('hex');
export const makeInputFp = (i: PrFactsInput): string =>
  digest(JSON.stringify(['pr-facts', i.pr, i.head, i.old, i.policyHash, i.build, i.main]));

export function prFactsPolicyHash(root: string): string {
  const policies = ['judging.yaml', 'judge-standards.yaml'];
  return digest(JSON.stringify(policies.map(file => readFileSync(join(root, 'graphs/policies', file), 'utf8'))));
}

export function prFactsJobParams(i: PrFactsInput): Record<string, string> {
  // SMART-RECEIPT-ONE (12-09 22:58: pr-facts cancelled 8,632 vs done 3,148 — the dedupe token carried the code build ⊕ the main ref,
  // so every main move and every rail install cancelled and re-queued every open PR's job). The token = the judging-rule hash ⊕ the
  // main the facts are measured on (`main` = the port's basis: it stays put while main's changes miss the PR's files). `build` is
  // where the worker runs — not part of the job's identity (the rules it applies are in policyHash).
  return { pr: String(i.pr), head: i.head, old: i.old ?? 'none', policy: digest(JSON.stringify([i.policyHash, i.main])),
    policyHash: i.policyHash, build: i.build, main: i.main };
}

export function prFactsJobInput(params: Readonly<Record<string, string>>): PrFactsInput | null {
  const { head = '', old = 'none', policyHash = '', build = '', main = '' } = params;
  const pr = Number(params.pr);
  if (!Number.isSafeInteger(pr) || pr < 1 || params.pr !== String(pr) || !SHA40.test(head) || (old !== 'none' && !SHA40.test(old)) ||
      !SHA40.test(build) || !SHA40.test(main) || !/^[0-9a-f]{64}$/u.test(policyHash)) return null;
  const input = { pr, head, old: old === 'none' ? null : old, policyHash, build, main };
  return params.policy === prFactsJobParams(input).policy ? input : null;
}

/** The envelope on file for (pr · head · old · policyHash) — any main — or null (the port reads its basis main from it). */
export function readEnvelopeMain(home: string, i: Pick<PrFactsInput, 'pr' | 'head' | 'old' | 'policyHash'>): string | null {
  try {
    const e = JSON.parse(readFileSync(envelopePath(home, i), 'utf8')) as Partial<PrFactsEnvelope>;
    return e?.pr === i.pr && e.head === i.head && e.old === i.old && e.policyHash === i.policyHash && typeof e.main === 'string' && SHA40.test(e.main) ? e.main : null;
  } catch { return null; }
}

const envelopePath = (home: string, i: Pick<PrFactsInput, 'pr' | 'head' | 'old' | 'policyHash'>): string =>
  join(home, 'pr-facts', `${i.pr}-${digest(JSON.stringify([i.head, i.old, i.policyHash]))}.json`);

export function writeEnvelope(home: string, e: PrFactsEnvelope): string {
  const path = envelopePath(home, e);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(e));
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
  return path;
}

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(s => typeof s === 'string' && s.trim() !== '');

export function validPrFactsResult(value: unknown, hasOld: boolean): value is ImmutablePrFacts {
  const r = value as ImmutablePrFacts | null;
  if (r?.ownChangeOk !== true || !strings(r.ownScenes) || !strings(r.diffScenes)) return false;
  if (!hasOld) return r.receiptDelta === undefined;
  const d = r.receiptDelta;
  return !!d && typeof d.valid === 'boolean' && typeof d.line === 'string' && !!d.line.trim() &&
    (d.valid ? d.rerunFocusedFor === undefined : strings(d.rerunFocusedFor));
}

export function readVerifiedEnvelope(home: string, input: PrFactsInput):
    { status: 'hit'; envelope: PrFactsEnvelope } | { status: 'miss' } | { status: 'reject'; why: string } {
  const reject = (why: string) => ({ status: 'reject' as const, why });
  let e: PrFactsEnvelope;
  try { e = JSON.parse(readFileSync(envelopePath(home, input), 'utf8')); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'miss' } : reject('unreadable'); }
  if (e?.schema !== 1 || e.kind !== 'pr-facts' || e.pr !== input.pr || e.head !== input.head || e.old !== input.old ||
      !strings([e.host, e.jobKey, e.at]) || !Number.isSafeInteger(e.attempt) || e.attempt < 1) return reject('schema');
  if (e.policyHash !== input.policyHash) return reject('policyHash');
  // The build the worker ran on is its own record (the job's identity is pr · head · old · policyHash · main).
  if (typeof e.build !== 'string' || !SHA40.test(e.build)) return reject('build');
  if (e.main !== input.main || e.inputFp !== makeInputFp({ ...input, build: e.build })) return reject('inputFp');
  if (!strings(e.reasons) || !e.reasons.length) return reject('reasons');
  if (!validPrFactsResult(e.result, input.old !== null)) return reject('result');
  return { status: 'hit', envelope: e };
}
