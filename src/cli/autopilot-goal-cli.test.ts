// CROWN-GOAL-APPLY — `autopilot goal set` posts one structured goal mail (literal expectations · temp ledger).
import { afterAll, afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { loadFleetConductorPolicy, readLedger, reviveCardedGoal, takeLock, type ConductorDeps, type ConductorPorts, type GoalRow } from '../kit/fleet-conductor/graph-nodes.js';
import { MsgStore } from '../msg/msg-store.js';
import { registerAutopilotGoalCommands } from './autopilot-goal-cli.js';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/conductor-revive-carded-goal-cli.js';

const root = mkdtempSync(join(tmpdir(), 'ap-goal-cli-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { process.exitCode = 0; });
let n = 0;

// An independent literal ladder: TC coordinates TC-H-CX-1; UX coordinates UX-H-1; coordinators report to OP.
const PARENT: Record<string, string> = { OP: 'CEO', TC: 'OP', UX: 'OP', 'TC-H-CX-1': 'TC', 'UX-H-1': 'UX' };
const literalLadder = { hq: 'OP', parentOf: (seat: string) => PARENT[seat] ?? 'OP' };

function run(args: string[]) {
  const db = join(root, `m${++n}.db`);
  const lines: string[] = [];
  const errors: string[] = [];
  const program = new Command().exitOverride();
  registerAutopilotGoalCommands(program, { msgPath: () => db, callerSeat: () => null, ladder: () => literalLadder, out: { log: (l) => { lines.push(l); }, error: (l) => { errors.push(l); } } });
  program.parse(['node', 'eln', ...args]);
  return { db, lines, errors };
}

test('OP sets OP\'s goal: one mail with the structured goal field, addressed to OP', () => {
  const r = run(['autopilot', 'goal', 'set', '--seat', 'OP', '착지 10/시간', '--from', 'OP', '--json']);
  expect(r.errors).toEqual([]);
  expect(JSON.parse(r.lines[0]!)).toEqual({ ok: true, msgId: 1, seat: 'OP', from: 'OP', goal: '착지 10/시간' });
  const store = new MsgStore(r.db);
  try {
    const m = store.getMessage(1)!;
    expect([m.from, m.to, m.kind, m.intent, m.goal, m.body]).toEqual(['OP', 'OP', 'goal', 'info', '착지 10/시간', 'Autopilot goal set by OP: 착지 10/시간']);
  } finally { store.close(); }
});

test('CLAUDE-OP may set a goal with a done line; TC is refused and nothing is posted', () => {
  const ok = run(['autopilot', 'goal', 'set', '--seat', 'op', 'A 골', '--from', 'CLAUDE-OP', '--done', '시간당 착지 10']);
  expect(ok.lines).toEqual(['goal mail #1 → OP: A 골 (applied by the seat\'s TUI on arrival)']);
  const s1 = new MsgStore(ok.db);
  try { expect(s1.getMessage(1)?.doneWhen).toBe('시간당 착지 10'); } finally { s1.close(); }
  const refused = run(['autopilot', 'goal', 'set', '--seat', 'OP', 'B 골', '--from', 'TC']);
  expect(refused.errors).toEqual(['autopilot goal set: TC is not above OP on the federation ladder (parent of OP = CEO) — only DIRECTOR / OP / CLAUDE-OP (any seat), a space coordinator (its own hands) or --crown-directive <id> may set a seat goal']);
  expect(process.exitCode).toBe(2);
  const s2 = new MsgStore(refused.db);
  try { expect(s2.getMessage(1)).toBeNull(); } finally { s2.close(); }
});

test('GOAL-SET-COORD-BY-OP: OP → TC posts; TC → its own hand posts; TC → UX is refused with the reason and posts nothing', () => {
  const opToTc = run(['autopilot', 'goal', 'set', '--seat', 'TC', '스페이스 주인 골', '--from', 'OP', '--json']);
  expect(opToTc.errors).toEqual([]);
  expect(JSON.parse(opToTc.lines[0]!)).toEqual({ ok: true, msgId: 1, seat: 'TC', from: 'OP', goal: '스페이스 주인 골' });
  const tcToHand = run(['autopilot', 'goal', 'set', '--seat', 'TC-H-CX-1', '손 골', '--from', 'TC', '--json']);
  expect(tcToHand.errors).toEqual([]);
  expect(JSON.parse(tcToHand.lines[0]!)).toEqual({ ok: true, msgId: 1, seat: 'TC-H-CX-1', from: 'TC', goal: '손 골' });
  const tcToUx = run(['autopilot', 'goal', 'set', '--seat', 'UX', '남의 골', '--from', 'TC']);
  expect(tcToUx.errors).toEqual(['autopilot goal set: TC is not above UX on the federation ladder (parent of UX = OP) — only DIRECTOR / OP / CLAUDE-OP (any seat), a space coordinator (its own hands) or --crown-directive <id> may set a seat goal']);
  expect(process.exitCode).toBe(2);
  const s = new MsgStore(tcToUx.db);
  try { expect(s.getMessage(1)).toBeNull(); } finally { s.close(); }
});

test('OP can revive a single conductor card through the autopilot goal CLI', () => {
  const lines: string[] = [];
  const calls: unknown[] = [];
  const program = new Command().exitOverride();
  registerAutopilotGoalCommands(program, {
    callerSeat: () => 'OP',
    revive: (id: string, by: string, fix?: string) => { calls.push([id, by, fix]); },
    out: { log: line => lines.push(line), error: line => { throw new Error(line); } },
  });
  program.parse(['node', 'eln', 'autopilot', 'goal', 'revive', 'LAND-REPAIR-45409']);
  expect(calls).toEqual([['LAND-REPAIR-45409', 'OP', undefined]]);
  expect(lines).toEqual(['LAND-REPAIR-45409 → routed']);
  // «a repair goes back only to a server whose own build holds the fix»: the commit reaches the door as it was named.
  program.parse(['node', 'eln', 'autopilot', 'goal', 'revive', 'LAND-REPAIR-45409', '--needs', 'f'.repeat(40)]);
  expect(calls[1]).toEqual(['LAND-REPAIR-45409', 'OP', 'f'.repeat(40)]);
});

test('a coordinator cannot use --from to impersonate an HQ seat for revival', () => {
  const errors: string[] = [];
  const program = new Command().exitOverride().configureOutput({ writeErr: line => errors.push(line.trim()) });
  registerAutopilotGoalCommands(program, {
    callerSeat: () => 'TC',
    ladder: () => literalLadder,
    revive: () => { throw new Error('unexpected write'); },
    out: { log: () => {}, error: line => errors.push(line) },
  });
  program.parse(['node', 'eln', 'autopilot', 'goal', 'revive', 'LAND-REPAIR-45409']);
  expect(errors).toEqual(['autopilot goal revive: HQ seat permission required']);
  expect(process.exitCode).toBe(2);
  expect(() => program.parse(['node', 'eln', 'autopilot', 'goal', 'revive', 'LAND-REPAIR-45409', '--from', 'OP']))
    .toThrow("unknown option '--from'");
});

function cardedGoal(id: string, over: Partial<GoalRow> = {}): GoalRow {
  return {
    id,
    version: '0.4.6',
    kind: 'repair',
    world: 'ops',
    priority: 'P0',
    title: id,
    done: '',
    route: 'goal',
    why: 'autopsy carded',
    status: 'carded',
    attempts: 2,
    at: '2026-12-18T00:00:00.000Z',
    triedHosts: ['minih'],
    batch: 'b1',
    host: 'minih',
    cls: 'unclassified',
    summary: 'legacy failure reason',
    ...over,
  };
}

function conductorDeps(dir: string, runId: string, now = new Date('2026-12-19T00:00:00.000Z')): ConductorDeps {
  return {
    now,
    dir,
    runId,
    policy: loadFleetConductorPolicy(),
    ports: {} as ConductorPorts,
  };
}

test('reviveCardedGoal preserves legacy summary and prior revived history across repeated revivals', () => {
  const dir = mkdtempSync(join(root, 'revive-history-'));
  const head1 = 'a'.repeat(40);
  const head2 = 'b'.repeat(40);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: { 'LAND-REPAIR-45409': cardedGoal('LAND-REPAIR-45409') },
    batches: {},
    pregates: {},
  }));

  reviveCardedGoal(conductorDeps(dir, 'r1', new Date('2026-12-19T01:00:00.000Z')), 'LAND-REPAIR-45409', 'OP', () => head1);
  const afterFirst = readLedger(conductorDeps(dir, 'r1')).goals['LAND-REPAIR-45409']!;
  expect(afterFirst.status).toBe('routed');
  expect(afterFirst.summary).toBeUndefined();
  expect(afterFirst.failureHistory).toEqual(['legacy failure reason']);
  expect(afterFirst.revived).toEqual({ at: '2026-12-19T01:00:00.000Z', attempts: 2, cls: 'unclassified', host: 'minih' });
  expect(afterFirst.revivedHistory).toEqual([
    { at: '2026-12-19T01:00:00.000Z', attempts: 2, cls: 'unclassified', host: 'minih', by: 'OP' },
  ]);

  const ledger = readLedger(conductorDeps(dir, 'r1'));
  ledger.goals['LAND-REPAIR-45409'] = {
    ...ledger.goals['LAND-REPAIR-45409']!,
    status: 'carded',
    attempts: 3,
    cls: 'blocked',
    host: 'aws2',
    summary: 'second failure reason',
  };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));

  reviveCardedGoal(conductorDeps(dir, 'r2', new Date('2026-12-19T02:00:00.000Z')), 'LAND-REPAIR-45409', 'OP', () => head2);
  const afterSecond = readLedger(conductorDeps(dir, 'r2')).goals['LAND-REPAIR-45409']!;
  expect(afterSecond.failureHistory).toEqual(['legacy failure reason', 'second failure reason']);
  expect(afterSecond.revived).toEqual({ at: '2026-12-19T02:00:00.000Z', attempts: 3, cls: 'blocked', host: 'aws2' });
  expect(afterSecond.revivedHistory).toEqual([
    { at: '2026-12-19T01:00:00.000Z', attempts: 2, cls: 'unclassified', host: 'minih', by: 'OP' },
    { at: '2026-12-19T02:00:00.000Z', attempts: 3, cls: 'blocked', host: 'aws2', by: 'OP' },
  ]);
});

test('takeLock grants mutual exclusion across concurrent processes so only one writes the ledger', async () => {
  const dir = mkdtempSync(join(root, 'lock-race-'));
  const ledgerFile = join(dir, 'ledger.json');
  writeFileSync(ledgerFile, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const graphNodesUrl = new URL('../kit/fleet-conductor/graph-nodes.ts', import.meta.url).href;
  const script = `
    import { readFileSync, writeFileSync } from 'node:fs';
    import { loadFleetConductorPolicy, takeLock } from ${JSON.stringify(graphNodesUrl)};
    const [dir, runId] = process.argv.slice(1);
    const lock = takeLock({ now: new Date('2026-12-19T00:00:00.000Z'), dir, runId, policy: loadFleetConductorPolicy(), ports: {} });
    if (lock.ok) {
      const ledger = JSON.parse(readFileSync(dir + '/ledger.json', 'utf8'));
      ledger.winner = runId;
      writeFileSync(dir + '/ledger.json', JSON.stringify(ledger));
    }
    console.log(JSON.stringify({ runId, ok: lock.ok }));
  `;
  const p1 = Bun.spawn(['bun', '-e', script, dir, 'cli-revive'], { stdout: 'pipe', stderr: 'pipe' });
  const p2 = Bun.spawn(['bun', '-e', script, dir, 'conductor-tick'], { stdout: 'pipe', stderr: 'pipe' });
  const [rc1, rc2, out1, out2] = await Promise.all([
    p1.exited,
    p2.exited,
    new Response(p1.stdout).text(),
    new Response(p2.stdout).text(),
  ]);
  expect([rc1, rc2]).toEqual([0, 0]);
  const results = [JSON.parse(out1.trim()), JSON.parse(out2.trim())] as Array<{ runId: string; ok: boolean }>;
  const winners = results.filter(r => r.ok);
  expect(winners).toHaveLength(1);
  expect(JSON.parse(readFileSync(ledgerFile, 'utf8')).winner).toBe(winners[0]!.runId);
});

test('reviveCardedGoal rolls back ledger when event write fails so retries remain possible', () => {
  const dir = mkdtempSync(join(root, 'event-fail-'));
  const head = 'c'.repeat(40);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: { 'LAND-REPAIR-45409': cardedGoal('LAND-REPAIR-45409') },
    batches: {},
    pregates: {},
  }));
  const eventsPath = join(dir, 'events.jsonl');
  mkdirSync(eventsPath);

  expect(() => reviveCardedGoal(conductorDeps(dir, 'r1'), 'LAND-REPAIR-45409', 'OP', () => head)).toThrow();
  const rolledBack = readLedger(conductorDeps(dir, 'r1')).goals['LAND-REPAIR-45409']!;
  expect(rolledBack.status).toBe('carded');
  expect(rolledBack.attempts).toBe(2);
  expect(rolledBack.summary).toBe('legacy failure reason');

  rmSync(eventsPath, { recursive: true, force: true });
  reviveCardedGoal(conductorDeps(dir, 'r2'), 'LAND-REPAIR-45409', 'OP', () => head);
  expect(readLedger(conductorDeps(dir, 'r2')).goals['LAND-REPAIR-45409']!.status).toBe('routed');
});

test('reviveCardedGoal rejects non-repair cards without clearing retry counts or work state', () => {
  const dir = mkdtempSync(join(root, 'non-repair-'));
  const original = cardedGoal('CELL-100', { kind: 'implement' });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: { 'CELL-100': original },
    batches: {},
    pregates: {},
  }));

  expect(() => reviveCardedGoal(conductorDeps(dir, 'r1'), 'CELL-100', 'OP', () => 'd'.repeat(40)))
    .toThrow('CELL-100 is not a PR repair goal');
  expect(readLedger(conductorDeps(dir, 'r1')).goals['CELL-100']).toEqual(original);
});

test('CONDUCTOR-REVIVE-CARDED-GOAL-CLI sim-world scenario passes end-to-end', async () => {
  const universeRoot = mkdtempSync(join(root, 'sim-revive-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const res = await simWorldScenarios[0]!.run({
    universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as Parameters<typeof simWorldScenarios[0]['run']>[0]);
  expect(res).toEqual({ ok: true });
  expect(events.length).toBeGreaterThan(0);
}, 60000);
