// kit/qa-ledger · live — read the existing ledgers into the pure view (ledger.ts). Read-only: the msg store is opened read-only,
// the jsonl ledgers are read from their tail (policy ledger.tail_lines). A source that fails contributes zero rows and its error
// (never a silent 0 · the retro prints it in its 출처 line).
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { MsgStore } from '../../msg/msg-store.js';
import {
  type BlockAnswerInput, type BlockInput, type HandInput, type JudgeCaseInput, type LandCaseInput, type LandEventInput, type MailInput, type QaLedger,
  type QaRow, type QaSource, type SubjectRules, blockRows, buildLedger, handRows, judgeRows, landRows, mailRows,
} from './ledger.js';
import type { QaRetroPolicy } from './policy.js';

/** The last `maxLines` lines of a jsonl file, parsed (torn lines skipped · missing file = []). */
export function readJsonlTail<T>(file: string, maxLines: number): T[] {
  if (!existsSync(file)) return [];
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const chunk = 1 << 20; let pos = size; let text = ''; let lines = 0;
    while (pos > 0 && lines <= maxLines) {
      const n = Math.min(chunk, pos); pos -= n;
      const buf = Buffer.alloc(n); readSync(fd, buf, 0, n, pos);
      text = buf.toString('utf8') + text;
      lines = text.split('\n').length;
    }
    const all = text.split('\n'); if (pos > 0) all.shift(); // the first partial line
    const out: T[] = [];
    for (const l of all.slice(-maxLines)) { if (!l.trim()) continue; try { out.push(JSON.parse(l) as T); } catch { /* torn */ } }
    return out;
  } finally { closeSync(fd); }
}

const parseRefs = (json: string | null | undefined): string[] => {
  if (!json) return [];
  try { const v = JSON.parse(json) as unknown; return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
};
const like = (ref: string): string => `%${JSON.stringify(ref)}%`;

interface MsgRow { id: number; sender: string; recipient: string; body: string; kind: string | null; intent: string | null; reply_to: number | null; created_at: string; refs_json: string | null }

/** ✋ roots in the window with their first outcome (resolve/reject · a reply that does not keep it waiting · an escalation). */
export function readHands(store: Pick<MsgStore, 'db'>, sinceIso: string, untilIso: string, keepsWaiting: (body: string, refs: readonly string[]) => boolean): HandInput[] {
  const rows = store.db.query(`SELECT id, sender, recipient, body, kind, intent, reply_to, created_at, refs_json FROM msg_messages
    WHERE created_at >= ? AND created_at < ? AND refs_json LIKE '%"block:%' AND refs_json LIKE '%"reason:%' ORDER BY id ASC`).all(sinceIso, untilIso) as MsgRow[];
  const out: HandInput[] = [];
  for (const r of rows) {
    const refs = parseRefs(r.refs_json);
    const of = refs.find(x => x.startsWith('hand-of:'));
    if (of && Number(of.slice(8)) !== r.id) continue; // a forward / escalation of an earlier root — the root is the question
    if (refs.some(x => x.startsWith('hand-escalated-from:'))) continue;
    const reason = refs.find(x => x.startsWith('reason:'))?.slice(7) ?? '';
    const blockId = refs.find(x => x.startsWith('block:'))?.slice(6);
    const cell = refs.find(x => x.startsWith('cell:'))?.slice(5);
    let outcome: HandInput['outcome'] = null;
    const outs = store.db.query(`SELECT sender, body, created_at, refs_json FROM msg_messages WHERE id > ? AND refs_json LIKE ?
      AND (refs_json LIKE ? OR refs_json LIKE ?) ORDER BY id ASC LIMIT 5`).all(r.id, like(`hand-of:${r.id}`), like('hand-outcome:resolve'), like('hand-outcome:reject')) as MsgRow[];
    for (const o of outs) {
      const orefs = parseRefs(o.refs_json);
      if (orefs.includes('hand-outcome:reject')) { outcome = { at: o.created_at, by: o.sender, how: 'reject' }; break; }
      if (!keepsWaiting(o.body, orefs)) { outcome = { at: o.created_at, by: o.sender, how: 'resolve' }; break; }
    }
    if (!outcome) {
      const reps = store.db.query(`SELECT sender, body, created_at, refs_json FROM msg_messages WHERE reply_to = ? AND sender <> ? ORDER BY id ASC LIMIT 5`).all(r.id, r.sender) as MsgRow[];
      const rep = reps.find(x => !keepsWaiting(x.body, parseRefs(x.refs_json)));
      if (rep) outcome = { at: rep.created_at, by: rep.sender, how: 'reply', auto: parseRefs(rep.refs_json).some(x => x.startsWith('rule:')) };
    }
    if (!outcome) {
      const esc = store.db.query(`SELECT sender, created_at FROM msg_messages WHERE id > ? AND refs_json LIKE ? ORDER BY id ASC LIMIT 1`).get(r.id, like(`hand-escalated-from:${r.id}`)) as MsgRow | null;
      if (esc) outcome = { at: esc.created_at, by: esc.sender, how: 'escalate' };
    }
    out.push({ id: r.id, at: r.created_at, from: r.sender, to: r.recipient, reason, ...(blockId ? { blockId } : {}), ...(cell ? { cell } : {}), body: r.body, outcome });
  }
  return out;
}

/** Mail questions in the window (policy ledger.mail) ⊕ each one's first reply from someone else. ✋ rows are the hand source's. */
export function readMailQuestions(store: Pick<MsgStore, 'db'>, sinceIso: string, untilIso: string, p: QaRetroPolicy['ledger']['mail'], deps: {
  machines: ReadonlySet<string>; parentOf?: (seat: string) => string;
}): MailInput[] {
  const kinds = [...new Set([...p.kinds, ...p.requestKinds])];
  if (kinds.length === 0) return [];
  const rows = store.db.query(`SELECT id, sender, recipient, body, kind, intent, reply_to, created_at, refs_json FROM msg_messages
    WHERE created_at >= ? AND created_at < ? AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY id ASC`).all(sinceIso, untilIso, ...kinds) as MsgRow[];
  const picked: MsgRow[] = [];
  for (const r of rows) {
    const refs = parseRefs(r.refs_json);
    if (refs.some(x => x.startsWith('block:')) && refs.some(x => x.startsWith('reason:'))) continue; // a ✋
    const kind = r.kind ?? '';
    if (p.kinds.includes(kind)) { picked.push(r); continue; }
    if (!p.requestKinds.includes(kind) || !p.requestIntents.includes(r.intent ?? '')) continue;
    const from = r.sender.toUpperCase(); const to = r.recipient.toUpperCase();
    if (deps.machines.has(from)) continue; // a machine's request is a work order, not a question
    let up = p.upTo.includes(to);
    if (!up && deps.parentOf) { try { up = deps.parentOf(from) === to; } catch { up = false; } }
    if (up) picked.push(r);
  }
  const replies = new Map<number, { at: string; by: string; refs: string[] }>();
  for (let i = 0; i < picked.length; i += 400) {
    const ids = picked.slice(i, i + 400).map(r => r.id);
    const reps = store.db.query(`SELECT reply_to, sender, created_at, refs_json FROM msg_messages WHERE reply_to IN (${ids.map(() => '?').join(',')}) ORDER BY id ASC`).all(...ids) as MsgRow[];
    const senderOf = new Map(picked.slice(i, i + 400).map(r => [r.id, r.sender]));
    for (const rep of reps) {
      const q = rep.reply_to!;
      if (replies.has(q) || rep.sender === senderOf.get(q)) continue;
      replies.set(q, { at: rep.created_at, by: rep.sender, refs: parseRefs(rep.refs_json) });
    }
  }
  return picked.map(r => ({
    id: r.id, at: r.created_at, from: r.sender, to: r.recipient, kind: r.kind ?? '', intent: r.intent, refs: parseRefs(r.refs_json), body: r.body,
    reply: replies.get(r.id) ?? null,
  }));
}

export interface LiveLedgerDeps {
  readonly stateRoot: string;
  readonly store: Pick<MsgStore, 'db'> | null;
  readonly machines: ReadonlySet<string>;
  readonly parentOf?: (seat: string) => string;
  readonly keepsWaiting: (body: string, refs: readonly string[]) => boolean;
}

/** Build the ledger for [sinceMs, untilMs) from the live sources. */
export function liveLedger(policy: QaRetroPolicy, sinceMs: number, untilMs: number, deps: LiveLedgerDeps): QaLedger {
  const sinceIso = new Date(sinceMs).toISOString(); const untilIso = new Date(untilMs).toISOString();
  const L = policy.ledger;
  const rules: SubjectRules = { cos: L.cos, docPrefixes: L.docPrefixes, machines: deps.machines };
  const parts: Array<{ source: QaSource; rows: QaRow[]; error?: string }> = [];
  const run = (source: QaSource, f: () => QaRow[]): void => {
    try { parts.push({ source, rows: f() }); } catch (e) { parts.push({ source, rows: [], error: e instanceof Error ? e.message : String(e) }); }
  };
  run('hand', () => { if (!deps.store) throw new Error('msg store unreadable'); return handRows(readHands(deps.store, sinceIso, untilIso, deps.keepsWaiting), rules); });
  run('block', () => blockRows({
    rows: readJsonlTail<BlockInput>(join(deps.stateRoot, 'steward', 'cell-blocks.jsonl'), L.tailLines),
    answers: readJsonlTail<BlockAnswerInput & { op?: string }>(join(deps.stateRoot, 'steward', 'block-answers.jsonl'), L.tailLines).filter(a => a.op === undefined || a.op === 'answer'),
    sinceMs, untilMs, kinds: L.block.kinds, noAnswerResumes: L.block.noAnswerResumes, autoResumes: L.block.autoResumes,
  }, rules));
  run('mail', () => { if (!deps.store) throw new Error('msg store unreadable'); return mailRows(readMailQuestions(deps.store, sinceIso, untilIso, L.mail, deps), rules); });
  run('judge', () => judgeRows(readJsonlTail<JudgeCaseInput>(join(deps.stateRoot, L.judge.cases), L.tailLines), { sinceMs, untilMs, refusedKinds: L.judge.refusedKinds, signKinds: L.judge.signKinds }, rules));
  run('land', () => landRows(readJsonlTail<LandEventInput>(join(deps.stateRoot, L.land.ledger), L.tailLines), {
    sinceMs, untilMs, refusedEvents: L.land.refusedEvents, answerEvents: L.land.answerEvents, door: L.land.door,
    ...landRecipients(deps.stateRoot),
  }, rules));
  return buildLedger(sinceIso, untilIso, parts);
}

/** AUTHOR-RESOLVE — the land graph's refusal cases (owner · resolution) ⊕ the classes it retries itself (land-steward
 *  incident.skip). Unreadable → nothing (the rows keep the AUTHOR placeholder with «no refusal case recorded»). */
export function landRecipients(stateRoot: string): { cases?: ReadonlyMap<string, LandCaseInput>; selfClasses?: readonly string[] } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const out: { cases?: Map<string, LandCaseInput>; selfClasses?: readonly string[] } = {};
  try {
    const { readCases } = require('../case-ledger/index.js') as typeof import('../case-ledger/index.js');
    const { INCIDENT_DOMAIN } = require('../../land-graph/refusal-incident.js') as typeof import('../../land-graph/refusal-incident.js');
    const cases = new Map<string, LandCaseInput>();
    for (const c of readCases(stateRoot, INCIDENT_DOMAIN)) {
      const opened = [...c.history].reverse().find(h => h.state === 'detected');
      const res = c.state === 'resolved' ? [...c.history].reverse().find(h => h.state === 'resolved') : undefined;
      cases.set(c.id, { owner: c.owner, why: opened?.why ?? '', detectedAt: c.detectedAt, ...(res ? { resolved: { at: res.at, why: res.why } } : {}) });
    }
    out.cases = cases;
  } catch { /* no case ledger */ }
  try {
    const { loadIncidentPolicy } = require('../../land-graph/lane-order.js') as typeof import('../../land-graph/lane-order.js');
    const p = loadIncidentPolicy();
    if (p) out.selfClasses = p.skip;
  } catch { /* no pack */ }
  /* eslint-enable @typescript-eslint/no-require-imports */
  return out;
}

/** Lands in the window (land-graph ledger `landed` events) — the KPI denominator «질문/착지». */
export function liveLandCount(policy: QaRetroPolicy, stateRoot: string, sinceMs: number, untilMs: number): number | null {
  try {
    const ev = readJsonlTail<LandEventInput>(join(stateRoot, policy.ledger.land.ledger), policy.ledger.tailLines);
    const prs = new Set<number>();
    for (const e of ev) { const t = Date.parse(e.at); if (policy.ledger.land.answerEvents.includes(e.event ?? '') && t >= sinceMs && t < untilMs && typeof e.pr === 'number') prs.add(e.pr); }
    return prs.size;
  } catch { return null; }
}

/** Machine addresses the federation declares (kit/mail-route/system-senders) ⊕ every demoted graph body's `body.address`
 *  (graphs/triggers/*.yaml — system-senders reads card addresses only, so SUPERVISOR-AUDITOR · FED-ANALYST … read as seats). */
export function machineAddresses(base: ReadonlySet<string>, triggersDir: string): ReadonlySet<string> {
  const out = new Set(base);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { parse } = require('yaml') as typeof import('yaml');
    for (const f of readdirSync(triggersDir)) {
      if (!f.endsWith('.yaml')) continue;
      try {
        const doc = readGraphFile(join(triggersDir, f)) as { body?: { address?: unknown } } | null;
        const a = doc?.body?.address;
        if (typeof a === 'string' && /^[A-Z][A-Z0-9_-]{1,63}$/u.test(a.trim().toUpperCase())) out.add(a.trim().toUpperCase());
      } catch { /* an unreadable graph declares nothing */ }
    }
  } catch { /* no dir */ }
  return out;
}

/** The live deps (state root · read-only msg store · machine addresses · ladder · the ✋ hold rule). Caller calls `close()`. */
export function openLiveLedgerDepsSync(stateRoot: string): LiveLedgerDeps & { close(): void } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  let store: MsgStore | null = null;
  try { const { openMsgStoreReadOnly } = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js'); store = openMsgStoreReadOnly(join(stateRoot, 'msg', 'messages.db')); } catch { store = null; }
  const { liveSystemSenders, PACKAGE_ROOT } = require('../mail-route/system-senders.js') as typeof import('../mail-route/system-senders.js');
  const ladderMod = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  let parentOf: ((s: string) => string) | undefined;
  try { const ladder = ladderMod.loadFederationLadder(); parentOf = (s: string) => ladder.parentOf(s); } catch { parentOf = undefined; }
  return {
    stateRoot, store, machines: machineAddresses(liveSystemSenders(), join(PACKAGE_ROOT, 'graphs', 'triggers')), ...(parentOf ? { parentOf } : {}), keepsWaiting: ladderMod.keepsWaiting,
    close: () => { try { store?.close(); } catch { /* read-only */ } },
  };
}

/** The live deps at the live state root. */
export async function openLiveLedgerDeps(): Promise<LiveLedgerDeps & { close(): void }> {
  const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
  return openLiveLedgerDepsSync(elanousStateRoot());
}
