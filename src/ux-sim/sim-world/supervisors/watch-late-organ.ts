import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { watchHeal } from '../../../kit/director-catch/heal.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';

// catchTick's declared organs all have writers. Exercise its real discovery for a named
// file, and its shipped healing entry directly for the otherwise unreachable nameless finding.
export function lateOrganProof() {
  const root = mkdtempSync(join(tmpdir(), 'watch-organ-'));
  const now = Date.UTC(2026, 11, 22), minute = 60000, head = 'a'.repeat(40);
  const path = 'stage-meter/last-tick.json';
  try {
    const db = openTriggerRegistry(root);
    try { registerTrigger(db, readTriggerDecl('graphs/triggers/stage-meter.yaml', process.cwd()), { now: new Date(now) }); }
    finally { db.close(); }
    const file = (p: string, data: object, at: number) => {
      writeJsonAtomic(join(root, p), data);
      utimesSync(join(root, p), new Date(at), new Date(at));
    };
    const wakes: string[] = [], repairs: string[] = [];
    const surgery = { wake: (graph: string) => { wakes.push(graph); return true as const; },
      value: () => 'not asked', repair: (cell: any) => { repairs.push(cell.body); return cell.id as string; } };
    const door = () => ({ rc: 0, out: 'ok' });
    const messages = (ref: string) => {
      const store = openMsgStore(join(root, 'msg/messages.db'));
      try { return store.list('GUARDIAN', 0, 100).filter(m => m.body.includes(ref)).length; }
      finally { store.close(); }
    };
    const tick = (offset: number, stale: boolean) => {
      const at = now + offset * minute;
      for (const p of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'loop-agents/steward-mail/last-tick.json']) file(p, {}, at);
      file(path, {}, stale ? now - 1000 * minute : at);
      file('loop-agents/heal/last-tick.json', { at: new Date(at).toISOString() }, at);
      file('land-rail/main-status.json', { head, status: 'green', checkedAt: new Date(at).toISOString() }, at);
      catchTick(root, at, { decisions: [], snapshot: { at, count: 0 }, git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '1000' }), hosts: () => ['a', 'b'], surgery, door });
    };
    tick(0, true);
    const first = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json')).episodes['Organ tick stale:' + path];
    const initial = { writer: first?.writer, wakes: [...wakes], repairs: repairs.filter(x => x.includes(path) && x.includes('Owner GUARDIAN')).length, ownerMail: messages(path) };
    tick(4, true);
    const beforeDeadline = messages(path);
    tick(5, true);
    const stillLate = { wakes: [...wakes], repairs: repairs.filter(x => x.includes(path) && x.includes('Owner GUARDIAN')).length, ownerMail: messages(path) };
    tick(6, false);
    // A second isolated case proves a successful wake does not send the next-rung mail.
    // The same real file is fresh on remeasurement, before the ladder advances.
    const healedRoot = mkdtempSync(join(tmpdir(), 'watch-healed-'));
    let healedMail: number;
    try {
      const hfile = (p: string, data: object) => writeJsonAtomic(join(healedRoot, p), data);
      hfile('loop-agents/heal/last-tick.json', { at: new Date(now).toISOString() });
      const finding = { line: 'Organ tick stale', ref: 'healed-file', evidence: 'late', writer: 'stage-meter' };
      const findings = new Map([['Organ tick stale:healed-file', finding]]);
      watchHeal(healedRoot, now, findings, () => false, door, 1000, surgery);
      hfile('loop-agents/heal/last-tick.json', { at: new Date(now + 5 * minute).toISOString() });
      watchHeal(healedRoot, now + 5 * minute, new Map(), () => true, door, 1000, surgery);
      const store = openMsgStore(join(healedRoot, 'msg/messages.db'));
      try { healedMail = store.list('GUARDIAN', 0, 100).filter(m => m.body.includes('healed-file')).length; } finally { store.close(); }
    } finally { rmSync(healedRoot, { recursive: true, force: true }); }
    const nameless = { line: 'Organ tick stale', ref: 'nameless-file', evidence: 'late' };
    const wakeCount = wakes.length;
    watchHeal(root, now + 6 * minute, new Map([['Organ tick stale:nameless-file', nameless]]), () => false, door, 1000, surgery);
    return { initial, beforeDeadline, stillLate, healedMail, namelessWakes: wakes.length - wakeCount, namelessMail: messages('nameless-file') };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const lateOrganExpected = { initial: { writer: 'stage-meter', wakes: ['stage-meter'], repairs: 1, ownerMail: 0 }, beforeDeadline: 0,
  stillLate: { wakes: ['stage-meter'], repairs: 1, ownerMail: 1 }, healedMail: 0, namelessWakes: 0, namelessMail: 1 };
