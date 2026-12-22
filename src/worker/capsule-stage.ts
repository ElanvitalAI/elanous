import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { failureHead } from './last-answer.js';
import { implementAbortClass } from '../self-implement/implement-budget.js';

export type CapsuleCode = { owner: string; stage: string; reason: string };
type Policy = {
  schema: string; codes: Record<string, Record<string, string>>;
  owner_by_stage: Record<string, string>;
  known_open: { cell: string; mission?: string; reason: string }[];
};
let cached: ReturnType<typeof compile> | undefined;
function compile(doc: Policy) {
  const rules = new Map<string, { stage: string; match: RegExp }>();
  const invalid = () => { throw Error('Invalid capsule-stage@1 policy'); };
  if (doc.schema !== 'capsule-stage@1' || Object.keys(doc.codes).length !== 10) invalid();
  for (const [i, name] of 'place host launch brain implement verify commit ship pr harvest'.split(' ').entries()) {
    const stage = 'S' + (i + 1);
    const entries = Object.entries(doc.codes[stage] ?? {});
    if (!entries.length || !/^[A-Z][A-Z0-9_]*$/.test(doc.owner_by_stage[stage] ?? '')) invalid();
    for (const [reason, pattern] of entries) {
      if (typeof pattern !== 'string' || !(stage === 'S10' && reason === 'ok') &&
        (!new RegExp('^' + name + '/[a-z][a-z0-9-]+$').test(reason) || !pattern)) invalid();
      rules.set(reason, { stage, match: new RegExp(pattern, 'i') });
    }
  }
  if (!rules.has('ok')) invalid();
  const known_open = (doc.known_open ?? []).filter(row => row?.cell && rules.has(row.reason) && row.reason !== 'ok');
  return { ...doc, known_open, rules };
}
export function loadCapsuleStageCodes() {
  return cached ??= compile(parse(readFileSync(new URL('../../graphs/policies/capsule-stage-codes.yaml', import.meta.url), 'utf8')));
}

type Detail = Partial<CapsuleCode> & { state?: string; summary?: string; detail?: string; refusal?: string; signal?: string | null };
export function classifyCapsuleStage(input: string | Detail): CapsuleCode {
  const e = typeof input === 'string' ? { detail: input } : input;
  const { rules, owner_by_stage } = loadCapsuleStageCodes();
  const code = (stage: string, reason: string) => ({ stage, reason, owner: owner_by_stage[stage] ?? 'unclassified' });
  if (e.state === 'done') return code('S10', 'ok');
  const raw = [e.detail, e.summary, e.refusal, e.signal, e.reason].filter(x => typeof x === 'string' && x).map(x => failureHead(x!)).join(' ');
  // A refused envelope may still carry a downstream code from an older worker.
  if (e.state === 'refused' && (e.reason === 'pr/head-mismatch' || e.reason === 'harvest/receipt-unparsed')) {
    for (const reason of ['place/spot-no-harvest', 'launch/spot-refused']) {
      const rule = rules.get(reason);
      if (rule?.match.test(raw)) return code(rule.stage, reason);
    }
  }
  const abort = /\bimplement-abort=([a-z-]+)/.exec(raw)?.[1] ?? implementAbortClass(raw);
  // A typed child result outranks incidental terms in the transcript.
  for (const [reason, { stage, match }] of rules)
    if (reason !== 'ok' && abort !== 'other' && match.test(abort)) return code(stage, reason);
  if (e.reason && e.reason !== 'ok' && e.reason !== 'brain/fake-pinned' && rules.has(e.reason)) return code(rules.get(e.reason)!.stage, e.reason);
  const text = raw;
  for (const [reason, { stage, match }] of rules)
    if (reason !== 'ok' && reason !== 'brain/fake-pinned' && (raw.includes(reason) || match.test(text))) return code(stage, reason);
  return code('unclassified', 'unclassified');
}
