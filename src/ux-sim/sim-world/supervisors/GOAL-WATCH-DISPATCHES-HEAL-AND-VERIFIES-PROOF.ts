import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { watchHealKpi } from '../../../kit/director-catch/heal.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadIncidentPolicy, readIncidents, tick as incidentTick } from '../../../kit/incident/index.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import type { SimWorldScenario } from '../types.js';
import { lateOrganProof, lateOrganExpected } from './watch-late-organ.js';

export const cases = ['closure', 'ineffective', 'dead-healer', 'surgery', 'unknown', 'no-recipe', 'late-meter'] as const;
export function exercise(mode: typeof cases[number]) {
  const root = mkdtempSync(join(tmpdir(), 'watch-heal-proof-'));
  // Synthetic clock and source events at catchTick, the graph's production entry; only external CLI is a port.
  const now = Date.UTC(2026, 11, 22), minute = 60000, head = 'a'.repeat(40), calls: string[][] = [], cut: string[] = [];
  let hosts = mode === 'surgery' ? [] as string[] : ['synthetic-a', 'synthetic-b'], board = false;
  const file = (path: string, data: object, offset = 0) => {
    writeJsonAtomic(join(root, path), data);
    utimesSync(join(root, path), new Date(now + offset * minute), new Date(now + offset * minute));
  };
  const main = (status: string, offset: number) => file('land-rail/main-status.json', { head, status,
    checkedAt: new Date(now + offset * minute).toISOString(), redSince: new Date(now).toISOString(), failingChecks: ['test'] }, offset);
  const tick = (offset: number, known = true) => {
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl',
      'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'stage-meter/last-tick.json']) file(path, {}, mode === 'late-meter' && path.startsWith('stage-meter/') && !cut.includes('stage-meter') ? -1000 : offset);
    file('loop-agents/steward-mail/last-tick.json', {}, mode === 'ineffective' ? -1000 : offset);
    if (mode !== 'dead-healer') file('loop-agents/heal/last-tick.json', { at: new Date(now + offset * minute).toISOString() }, offset);
    return catchTick(root, now + offset * minute, { decisions: [], snapshot: { at: now + offset * minute, count: 0 },
      git: args => ({ status: known ? 0 : 1, stderr: '', stdout: args[0] === 'rev-parse' ? head : '1000' }),
      hosts: () => hosts,
      surgery: { wake: graph => { cut.push(graph); return true; }, value: () => 'not asked',
        repair: (cell, urgent) => { if (!board) throw Error('board is locked'); cut.push(`${urgent ? 'P0' : 'P1'} ${cell.id.replace(/\d+$/, '')}`); return cell.id; } },
      door: args => { calls.push([...args]); return { rc: 0, out: 'accepted, not verified' }; } });
  };
  try {
    if (mode === 'late-meter') {
      const db = openTriggerRegistry(root);
      try { registerTrigger(db, readTriggerDecl('graphs/triggers/stage-meter.yaml', process.cwd()), { now: new Date(now) }); }
      finally { db.close(); }
    }
    main(['closure', 'unknown'].includes(mode) ? 'red' : 'green', 0);
    if (mode === 'no-recipe') appendJsonl(join(root, 'land-graph/train.jsonl'), {
      at: new Date(now).toISOString(), event: 'train.serve-done', requeued: [1, 2, 3, 4] });
    tick(0);
    if (mode === 'closure') { main('green', 1); tick(1); }
    const first = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const before = Object.values(first.episodes).filter((e: any) => e.status === 'closed').length;
    const debt = () => (watchHealKpi(root, now + 30 * minute) as Record<string, number>).surgery_without_repair;
    const owed = [debt()]; board = true; hosts = ['synthetic-a', 'synthetic-b'];
    main('green', 5);
    tick(5, mode !== 'unknown'); tick(10, mode !== 'unknown'); tick(15, mode !== 'unknown');
    if (mode === 'surgery') { hosts = []; main('green', 20); tick(20); }
    if (mode === 'ineffective') for (const m of [20, 25, 30, 35, 40]) { main('green', m); tick(m); }
    owed.push(debt());
    const state = readJson<any>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const episodes = Object.values(state.episodes) as any[];
    const relevant = episodes.find(e => e.line === ({ closure: 'Main RED', unknown: 'Main RED', ineffective: 'Organ tick stale', 'late-meter': 'Organ tick stale',
      'dead-healer': 'Heal organ not ticking', surgery: 'Gate capacity low', 'no-recipe': 'Batch requeue' }[mode]));
    const store = openMsgStore(join(root, 'msg/messages.db'));
    let p0: number;
    try { p0 = store.list('OP', 0, 100).filter(m => m.body.startsWith('P0 ')).length; } finally { store.close(); }
    let genericNotices = 0;
    incidentTick({ stateRoot: root, policy: loadIncidentPolicy().policy!, notify: () => { genericNotices++; } }, new Date(now + 60 * minute));
    const incident = readIncidents({ stateRoot: root, policy: loadIncidentPolicy().policy! }).find(i => i.key === relevant?.key);
    const rxPath = join(root, 'coord-homeostasis/prescriptions.jsonl');
    const actions = existsSync(rxPath) ? readFileSync(rxPath, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.state === 'open').map(r => r.action).join(',') : '';
    return { cut: cut.join(' > '), owed: owed.join(','), genericNotices, actions, before, status: relevant?.status, rung: relevant?.rung, p0,
      immediate: Object.values(first.episodes).some((e: any) => e.line === 'Heal organ not ticking' && e.status === 'escalated'),
      dispatched: calls.filter(a => a[0] === 'fail').length, incident: incident?.state,
      verified: state.events.filter((e: any) => e.kind === 'verified').length };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
export const expected = {
  closure: { before: 0, status: 'closed', dispatched: 0, cut: 'train-manager-agent > P1 HEAL-FIX-MAIN-RED-', incident: 'resolved', verified: 1 },
  ineffective: { status: 'escalated', rung: 2, p0: 1, genericNotices: 0, actions: '', cut: 'steward-mail > P1 HEAL-FIX-ORGAN-TICK-STALE- > steward-mail > P0 HEAL-FIX-ORGAN-TICK-STALE-' },
  // a late tick file outside loop-agents/ has a writer too: it is woken, and the case ends when the file is fresh again
  'late-meter': { status: 'closed', p0: 0, cut: 'stage-meter > P1 HEAL-FIX-ORGAN-TICK-STALE-' },
  'dead-healer': { status: 'escalated', immediate: true, p0: 1 },
  // The board was locked at the first step: the repair is owed, then paid. The second stop in a day makes it P0.
  surgery: { status: 'open', p0: 0, owed: '1,0', cut: 'guardian-spot-workers > P1 HEAL-FIX-GATE-CAPACITY-LOW- > guardian-spot-workers > P0 HEAL-FIX-GATE-CAPACITY-LOW-' },
  unknown: { status: 'escalated', verified: 0 },
  'no-recipe': { status: 'escalated', dispatched: 0, cut: 'train-manager-agent > P1 HEAL-FIX-BATCH-REQUEUE-' },
};
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(mode => ({
  id: mode === 'closure' ? 'GOAL-WATCH-DISPATCHES-HEAL-AND-VERIFIES-PROOF' : 'watch-heal-' + mode,
  title: 'WATCH real entry: ' + mode,
  async run(ctx) {
    const row = exercise(mode); ctx.recorder.event('watch.heal', row);
    if (mode === 'closure') {
      const organ = lateOrganProof(); ctx.recorder.event('watch.late-organ', organ);
      if (JSON.stringify(organ) !== JSON.stringify(lateOrganExpected))
        return { ok: false, reason: 'late-organ-contract', diff: `expected ${JSON.stringify(lateOrganExpected)} observed ${JSON.stringify(organ)}` };
    }
    return Object.entries(expected[mode]).every(([key, value]) => row[key as keyof typeof row] === value)
      ? { ok: true } : { ok: false, reason: 'watch-contract', diff: JSON.stringify(row) };
  },
}));
