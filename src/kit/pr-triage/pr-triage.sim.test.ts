// BRD-PR-TRIAGE-MISSION sim scenes (docs/goals/BRD-PR-TRIAGE-MISSION.contract.yaml C1–C3 · E1–E3 · U1): a synthetic open-PR
// list runs through the mission's graph nodes in order (observe → classify → judge → act) against a synthetic world (no gh,
// no mail store, no door) and the triage.jsonl / outbox rows are checked. The rules and numbers are the repo policy file.
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { classify, deriveFlags, parsePrTriagePolicy, planEffects, emptyLedger, type PrFacts } from './index.js';
import { loadPolicy, missionHome, runPrTriageNode, standingJobs, type Ports } from './node.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/PR-TRIAGE-HOURLY-ORGAN.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

const pol = loadPolicy();
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const MS_PER_MINUTE = 60_000; // 출처: the unit of protect_recent_min (graphs/policies/pr-triage.yaml)
const old = NOW - (pol.protectRecentMin + 60) * MS_PER_MINUTE;   // outside the protection window
const fresh = NOW - (pol.protectRecentMin / 2) * MS_PER_MINUTE;  // inside it
const h = (n: number, v = 'a') => `${v}${String(n).padStart(39, '0')}`;
const body = 'x'.repeat(pol.signals.skeletonBodyCharsMax + 50);

const pr = (n: number, o: Partial<PrFacts> = {}): PrFacts => ({
  pr: n, head: h(n), title: `feat: thing ${n}`, base: 'main', branch: `OP/thing-${n}`, draft: false, body, labels: [],
  pushedAtMs: old, green: false, olderReceipt: false, review: null, redSteps: [], landRefusals: [], inMain: null, held: false,
  leasedBy: null, cell: `CELL-${n}`, owner: n % 2 ? 'TC' : 'UX', ...o,
});

/** A–F one each ⊕ a 2h-protected duplicate ⊕ a title-only duplicate ⊕ an ambiguous red ⊕ a repair-exhausted PR. */
const world = (): PrFacts[] => [
  pr(101, { green: true, review: pol.signals.reviewPassVerdicts[0]! }),                                   // A
  pr(102, { olderReceipt: true }),                                                                           // B
  pr(103, { redSteps: [pol.signals.repairRedSteps[0]!] }),                                                  // C
  pr(104, { landRefusals: [pol.signals.conflictRefusals[0]!] }),                                           // D (conflict)
  pr(105, { inMain: 'already in main — same patch-id as a main commit' }),                                  // E
  pr(106, { draft: true, body: '', title: 'wip skeleton' }),                                                 // F (skeleton draft)
  pr(107, { inMain: 'already in main — same patch-id as a main commit', pushedAtMs: fresh }),               // protected dup → not E
  pr(108, { title: 'feat: thing 105' }),                                                                     // title-only dup → D
  pr(109, { redSteps: ['focused'] }),                                                                         // ambiguous → D (ask B)
];
const expected: Record<number, string> = { 101: 'A', 102: 'B', 103: 'C', 104: 'D', 105: 'E', 106: 'F', 107: 'D', 108: 'D', 109: 'D' };

interface Sim { ports: Ports; doors: string[][]; closes: { pr: number; comment: string }[]; mails: { key: string; to: string; body: string }[] }
function sim(prs: () => PrFacts[]): Sim {
  const doors: string[][] = []; const closes: Sim['closes'] = []; const mails: Sim['mails'] = []; const seen = new Set<string>();
  return {
    doors, closes, mails,
    ports: {
      now: () => NOW,
      facts: async () => prs(),
      repairHosts: () => ['room'],
      door: argv => {
        doors.push([...argv]);
        const answer = argv[1] === 'train' ? { cars: [{ pr: 101, head: h(101) }], blocked: [] }
          : argv[1] === 'repair' ? { pr: Number(argv[3]), head: argv[5], result: 'repaired', why: 'focused passed' }
          : argv[0] === 'job' ? { key: 'job', kind: 'pregate-light', status: 'queued', params: { pr: argv[7]?.slice(3), head: argv[9]?.slice(5) } } : { result: 'up-to-date' };
        return { ok: true, stdout: JSON.stringify(answer) };
      },
      close: (n, comment) => { closes.push({ pr: n, comment }); return { ok: true }; },
      mail: (_root, key, _from, to, b) => { if (seen.has(key)) return { fresh: false }; seen.add(key); mails.push({ key, to, body: b }); return { fresh: true }; },
    },
  };
}
const ctx = (root: string, operation: string, outputs: Record<string, { outcome?: string; choice?: string }> = {}) =>
  ({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs });
async function mission(root: string, s: Sim, brain?: string) {
  const out: Record<string, Record<string, unknown>> = {};
  for (const op of ['observe', 'classify', 'judge', 'act']) {
    const outputs: Record<string, { outcome?: string; choice?: string }> = brain ? { brain: { outcome: brain, choice: brain } } : {};
    out[op] = await runPrTriageNode(ctx(root, op, outputs), s.ports, pol);
  }
  return out;
}
const rowsOf = (root: string) => readFileSync(join(missionHome(root), 'triage.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { pr: number; cls: string; at: string });
const outboxOf = (root: string) => readFileSync(join(missionHome(root), 'outbox.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { key: string; cls: string; state: string });

const roots: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'brd-pr-triage-')); roots.push(d); return d; };
afterEach(() => { for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('BRD PR triage mission (sim world)', () => {
  test('U1 · C1: one mission run — every open PR in exactly one class, the expected one', async () => {
    const root = tmp(); const s = sim(world);
    const out = await mission(root, s);
    expect(out.judge!.outcome).toBe('ok');
    const rows = rowsOf(root);
    expect(rows.map(r => r.pr).sort()).toEqual(Object.keys(expected).map(Number).sort());
    for (const r of rows) expect(r.cls).toBe(expected[r.pr]!);
  });

  test('C2: E closes only with in-main evidence · the comment carries it · the branch is never deleted · a 2h-protected duplicate stays open', async () => {
    const root = tmp(); const s = sim(world);
    await mission(root, s);
    expect(s.closes.map(c => c.pr)).toEqual([105]);
    expect(s.closes[0]!.comment).toContain('same patch-id as a main commit');
    expect(s.closes[0]!.comment).toContain('branch is kept');
    expect(s.closes[0]!.comment).not.toMatch(/['`]/);
    // the protected duplicate is named in its owner's mail as held by protection
    const mail107 = s.mails.find(m => m.body.includes('#107'))!;
    expect(mail107.body).toContain(`push < ${pol.protectRecentMin} min`);
  });

  test('E1: a duplicate by title only (no patch-id / main evidence) is never E', () => {
    const rows = classify(world(), pol, NOW);
    expect(rows.find(r => r.pr === 108)!.cls).toBe('D');
    expect(deriveFlags(world().find(p => p.pr === 108)!, pol, NOW).in_main).toBe(false);
  });

  test('E2: a draft with a skeleton body → F (kept) · no job, close or mail for it', async () => {
    const root = tmp(); const s = sim(world);
    await mission(root, s);
    expect(rowsOf(root).find(r => r.pr === 106)!.cls).toBe('F');
    expect(deriveFlags(world().find(p => p.pr === 106)!, pol, NOW).skeleton).toBe(true);
    expect(s.closes.some(c => c.pr === 106)).toBe(false);
    expect(s.mails.some(m => m.body.includes('#106'))).toBe(false);
    expect(outboxOf(root).some(o => o.key.includes(':106:'))).toBe(false);
  });

  test('C3: B and C are one job each per PR per head · D is one mail per owner per mission · mail text has no quote or backtick', async () => {
    const root = tmp(); const s = sim(world);
    await mission(root, s);
    const box = outboxOf(root);
    expect(box.filter(o => o.cls === 'B').map(o => o.key)).toEqual([`B:102:${h(102)}`]);
    expect(box.filter(o => o.cls === 'C').map(o => o.key)).toEqual([`C:103:${h(103)}`]);
    expect(box.filter(o => o.cls === 'A').map(o => o.key)).toEqual([`A:101:${h(101)}`]);
    expect(box.filter(x => ['A', 'B', 'C'].includes(x.cls)).map(o => o.state)).toEqual(['sent', 'sent', 'sent']);
    expect(s.doors).toEqual([
      ['land', 'train', 'resolve', '101', '--diagnose', '--json'],
      ['land', 'smart-merge', '102', '--head', h(102), '--branch', 'OP/thing-102', '--json'],
      ['job', 'submit', '--kind', 'pregate-light', '--by', 'BRD', '--param', 'pr=102', '--param', 'head=' + h(102), '--json'],
      ['land', 'repair', 'one', '103', '--head', h(103), '--branch', 'OP/thing-103', '--class', 'normal', '--hosts', 'room'],
    ]);
    const owners = s.mails.map(m => m.to).sort();
    expect(owners).toEqual([...new Set(owners)]);           // one per owner
    expect(owners).toEqual(['TC', 'UX']);                    // D: 104(UX) 107(TC) 108(UX) 109(TC)
    for (const m of s.mails) expect(m.body).not.toMatch(/['`]/);
  });

  test('E1: retry a failed submit and transient repairs without replaying the merge or exhausting repairs', async () => {
    const root = tmp();
    const s = sim(() => [pr(102, { olderReceipt: true }), pr(103, { redSteps: ['ratchet'] })]);
    const run = s.ports.door;
    let attempt = 0;
    s.ports = { ...s.ports, door(argv) {
      const ok = run(argv);
      if (argv[1] === 'smart-merge') return { ok: true, stdout: JSON.stringify({ result: 'merged', newHead: h(102, 'b') }) };
      if (argv[0] === 'job' && !attempt) return { ok: false };
      if (argv[1] === 'repair' && ++attempt < 3) return { ok: true, stdout: JSON.stringify({ pr: 103, head: h(103), result: 'transient' }) };
      return ok;
    } };
    for (const failed of [2, 1, 0, 0]) expect((await mission(root, s)).act!.failed).toBe(failed);
    expect(s.doors.filter(a => a[1] === 'smart-merge')).toHaveLength(1);
    expect(s.doors.filter(a => a[0] === 'job').map(a => a[9])).toEqual(['head=' + h(102, 'b'), 'head=' + h(102, 'b')]);
    expect(outboxOf(root).map(o => [o.key, o.state])).toEqual([
      [`B:102:${h(102)}`, 'failed'], [`C:103:${h(103)}`, 'failed'],
      [`B:102:${h(102)}`, 'sent'], [`C:103:${h(103)}`, 'failed'], [`C:103:${h(103)}`, 'sent'],
    ]);
  });

  test('outbox-only keys upgrade once and a blocked green head stays retryable', async () => {
    const root = tmp();
    const s = sim(() => world().slice(0, 3));
    await runPrTriageNode(ctx(root, 'observe'), s.ports, pol);
    writeFileSync(join(missionHome(root), 'ledger.json'), JSON.stringify({
      ...emptyLedger(), repairs: { 103: 2 }, jobs: { [`B:102:${h(102)}`]: 'old', [`C:103:${h(103)}`]: 'old' },
    }));
    const live = s.ports;
    s.ports = { ...live, door: argv => argv[1] === 'train'
      ? { ok: true, stdout: JSON.stringify({ cars: [{ pr: 101, head: h(101) }], blocked: [[101, 'repeat-cap']] }) }
      : live.door(argv) };
    expect((await mission(root, s)).act!.failed).toBe(1);
    s.ports = live;
    expect((await mission(root, s)).act!.jobs).toBe(1);
    expect((await mission(root, s)).act!.jobs).toBe(0);
    expect(outboxOf(root).filter(o => o.state === 'sent').map(o => o.cls)).toEqual(['B', 'C', 'A']);
  });

  test('E3: a re-run on the same heads → no second job, close or mail', async () => {
    const root = tmp(); const s = sim(world);
    await mission(root, s);
    const before = { doors: s.doors.length, closes: s.closes.length, mails: s.mails.length, box: outboxOf(root).length };
    const second = await mission(root, s);
    expect(second.act!.jobs).toBe(0);
    expect(second.act!.closes).toBe(0);
    expect(second.act!.mails).toBe(0);
    expect({ doors: s.doors.length, closes: s.closes.length, mails: s.mails.length, box: outboxOf(root).length }).toEqual(before);
    // a new head on one PR is new work: exactly one new job
    const moved = () => world().map(p => (p.pr === 102 ? { ...p, head: h(102, 'b') } : p));
    const s2 = { ...s, ports: { ...s.ports, facts: async () => moved() } };
    const third = await mission(root, s2);
    expect(third.act!.jobs).toBe(1);
  });

  test('the LLM decision moves only the rows a rule marks ask · keep / failure leaves them on the rule class', async () => {
    const keep = tmp(); await mission(keep, sim(world), 'keep');
    expect(rowsOf(keep).find(r => r.pr === 109)!.cls).toBe('D');
    const failed = tmp(); await mission(failed, sim(world), 'failed');
    expect(rowsOf(failed).find(r => r.pr === 109)!.cls).toBe('D');
    const move = tmp(); await mission(move, sim(world), 'move');
    const rows = rowsOf(move);
    expect(rows.find(r => r.pr === 109)!.cls).toBe('B');
    for (const r of rows.filter(x => x.pr !== 109)) expect(r.cls).toBe(expected[r.pr]!);
  });

  test('a protected E that stays blocked hitl_after_runs times raises one HITL card · C past repair_fail_max → D ⊕ autopsy once', async () => {
    let ledger = emptyLedger(); let hitl = 0; let autopsy = 0;
    for (let run = 0; run < pol.hitlAfterRuns + 1; run++) {
      const p = planEffects(classify(world(), pol, NOW, ledger.repairs), pol, ledger, new Date(NOW + run * MS_PER_MINUTE));
      hitl += p.hitl.length; ledger = p.ledger;
    }
    expect(hitl).toBe(1);
    ledger = emptyLedger();
    for (let run = 0; run < pol.repairFailMax + 2; run++) {
      const prs = world().map(p => (p.pr === 103 ? { ...p, head: h(103, String.fromCharCode(98 + run)) } : p)); // a new head each repair
      const rows = classify(prs, pol, NOW, ledger.repairs);
      const p = planEffects(rows, pol, ledger, new Date(NOW + run * MS_PER_MINUTE));
      autopsy += p.autopsy.length; ledger = p.ledger;
      if (run >= pol.repairFailMax) expect(rows.find(r => r.pr === 103)!.cls).toBe('D');
    }
    expect(ledger.repairs['103']).toBe(pol.repairFailMax);
    expect(autopsy).toBe(2); // one per stuck head (each new head is a new autopsy key)
  });

  test('policy: the graph cron fires runs_per_day times · unknown flags are refused · the graph names loop:brd@1 and BRD supervises it', () => {
    const repo = resolve(import.meta.dir, '../../..');
    const g = readGraphFile(join(repo, 'graphs/triggers/brd-pr-triage.yaml')) as { loop: { trigger: { cron: string } }; supervisors: { ref: string }[] };
    const hours = g.loop.trigger.cron.split(' ')[1]!.split(',');
    expect(hours.length).toBe(pol.runsPerDay);
    expect(g.supervisors.map(s => s.ref)).toContain('loop:brd@1');
    const agent = parse(readFileSync(join(repo, 'graphs/loop-agents/brd/agent.yaml'), 'utf8')) as { supervises: { graph: string }[] };
    expect(agent.supervises.map(s => s.graph)).toContain('brd-pr-triage');
    const text = readFileSync(join(repo, 'graphs/policies/pr-triage.yaml'), 'utf8');
    expect(() => parsePrTriagePolicy(text.replace('[conflict]', '[no_such_flag]'))).toThrow(/unknown flag/);
  });
});

// Exercise the standing PR-LEAD entry, not the separate BRD graph.
test('standing triage keeps malformed gate replies retryable', async () => {
  const root = tmp();
  const ctx = { universeRoot: root, seed: 1, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});

test('gate admission rejects empty, malformed, unknown, failed and wrong-head replies', async () => {
  const row = { pr: 102, head: h(102), branch: 'branch', title: 'change', owner: 'OP', cell: null,
    cls: 'B' as const, why: 'retry gate', rule: 'fallback' as const };
  const job = { key: 'job', kind: 'pregate-light', status: 'queued', params: { pr: '102', head: h(102) } };
  const bad = ['', '{', 'unknown', '{}', JSON.stringify({ ...job, status: 'failed' }),
    JSON.stringify({ ...job, status: 'done', result: { rc: 1 } }),
    JSON.stringify({ ...job, params: { ...job.params, head: h(103) } })];
  for (const output of bad) {
    const root = tmp(); let gates = 0, merges = 0;
    const io = { door: (argv: readonly string[]) => {
      if (argv[1] === 'smart-merge') { merges++; return { ok: true, stdout: JSON.stringify({ result: 'up-to-date' }) }; }
      gates++; return { ok: true, stdout: gates === 1 ? output : JSON.stringify(job) };
    } };
    expect((await standingJobs(root, new Date(NOW), io, pol).send(row)).state).toBe('failed');
    expect((await standingJobs(root, new Date(NOW), io, pol).send(row)).state).toBe('launched');
    expect((await standingJobs(root, new Date(NOW), io, pol).send(row)).state).toBe('launched-before');
    expect([merges, gates]).toEqual([1, 2]);
  }
});
