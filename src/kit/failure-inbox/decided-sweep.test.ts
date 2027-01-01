import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger } from '../fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../pipeline-check/index.js';
import { opsNumber } from '../ops-values/reader.js';
import { cellBody, endWhatIsOver, failures, recordFleetOutcome, reopenSweep, submitFailure, sweepFailures } from './index.js';
import { reapRecoveryGoals } from './recovery-goals.js';
import { inboxSnapshot } from './snapshot.js';

test('a ledger-blocked decided failure receives the first goal in the next sweep', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decided-sweep-'));
  try {
    const now = Date.parse('2026-12-23T03:15:00Z');
    const blocked = await submitFailure('Old repair needs a fleet hand', { kind: 'loop', ref: 'old', by: 'TEST' }, root, now - 60_000);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...blocked, status: 'routed', routed: now - 60_000,
      verdict: 'STRUCTURAL', priority: 'P0', owner: 'RECOVERY', error: 'conductor holds the ledger' }) + '\n');
    writeFileSync(join(root, 'failure-inbox-sweep.json'), JSON.stringify({ cursor: { [blocked.id]: { touched: now + 100000 } } }));
    for (let i = 0; i < 24; i++) await submitFailure('New unrelated failure ' + i, { kind: 'loop', ref: 'new-' + i, by: 'TEST' }, root, now + i);
    const registered: string[] = [];
    await sweepFailures(root, now + 1000, { brain: async () => 'P0 surgery STRUCTURAL', register(_version, cell) { registered.push(cell.id); } });
    expect(registered[0]).toBe('FU-RECOVERY-' + blocked.id);
    expect(failures(root).find(r => r.id === blocked.id)?.goalId).toBe('FU-RECOVERY-' + blocked.id);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a failure closed by a green test and reported red again gets a new repair goal by itself (UNDO-OF-A-CLOSE)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'undo-close-'));
  try {
    const now = Date.parse('2026-12-29T14:00:00Z'), line = 'src/kit/failure-inbox/recovery-loop.test.ts > the thing holds', by = { kind: 'test' as const, ref: line, by: 'OP', evidence: 'expected 1, received 2' };
    const first = await submitFailure(line, by, root, now - 60_000);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...first, status: 'closed', closed: now - 30_000, proof: 'test green receipt.jsonl' }) + '\n');
    const again = await submitFailure(line, by, root, now);
    expect(again.id).not.toBe(first.id);
    await sweepFailures(root, now + 1000, { brain: async () => 'P0 medium STRUCTURAL', register() {} });
    const row = failures(root).find(r => r.id === again.id)!;
    expect([row.status, row.closed, row.error]).toEqual(['routed', undefined, undefined]);
    const goal = Object.values(readLedger({ dir: loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root) }).goals).find(g => g.id === row.goalId);
    expect(goal?.status).toBe('verified');
    expect(failures(root).find(r => r.id === first.id)?.status).toBe('closed');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('new failures share one bound of repair goals an hour, and a record that ended another way is not closed again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'new-goal-bound-'));
  try {
    const now = Date.parse('2026-12-30T00:00:00Z'), perHour = opsNumber('failure-inbox.yaml#sweep_new_goals_per_hour', root);
    const file = join(root, 'failure-inbox-sweep.json'), ended = await submitFailure('This one ended another way', { kind: 'loop', ref: 'ended', by: 'TEST' }, root, now - 60_000);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...ended, status: 'closed', closed: now - 50_000, proof: 'PR merged #1',
      pendingClose: { proof: 'superseded-by other', requestedAt: now - 55_000, fingerprint: 'x' } }) + '\n');
    for (const n of ['alpha', 'beta', 'gamma']) await submitFailure('Worker ' + n + ' stopped', { kind: 'other', ref: 'worker-' + n, by: 'TEST', evidence: 'Error: ' + n + ' exited 7' }, root, now);
    const goals = () => failures(root).filter(r => r.goalId).length;
    const sweep = (at: number) => sweepFailures(root, at, { brain: async () => 'P0 medium STRUCTURAL', register() {} });
    const before = failures(root).find(r => r.id === ended.id);
    writeFileSync(file, JSON.stringify({ cursor: {}, openedNew: Array.from({ length: perHour - 1 }, () => now - 1000) }));
    await sweep(now + 1000);
    expect(goals()).toBe(1);
    expect(failures(root).filter(r => r.status === 'new')).toHaveLength(2);
    await sweep(now + 2000);
    expect(goals()).toBe(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).openedNew).toHaveLength(perHour);
    // the hour is over for the earlier ones
    writeFileSync(file, JSON.stringify({ cursor: {}, openedNew: [] }));
    await sweep(now + 3000);
    expect(goals()).toBe(3);
    expect(failures(root).find(r => r.id === ended.id)).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a mass failure case names a landing PR, a newer-build-only installation, or no suspect, and stays open on timeout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'suspect-sweep-'));
  try {
    const firstAt = Date.parse('2026-12-27T10:00:00Z');
    const now = Date.parse('2026-12-27T12:00:00Z');
    for (let i = 0; i < 200; i++) {
      recordFleetOutcome('alpha_token_crash on host', {
        kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:alpha',
        observedAt: firstAt, fleetTotal: 400, fleetServer: 'srv-1',
      }, root, now, `alpha-${i}`, { git: () => ({ status: 1, stdout: '' }) });
    }
    await sweepFailures(root, now, {
      landings: () => [
        { pr: 70001, at: firstAt - 2 * 3600_000, addedLines: ['throw new Error("alpha_token_crash on host")'] },
        { pr: 70002, at: firstAt + 30 * 60_000, addedLines: ['throw new Error("alpha_token_crash on host")'] },
      ],
    });
    const r1 = failures(root)[0]!;
    expect(r1.suspect).toBe('PR #70001');
    expect(cellBody(r1)).toContain('Suspect: PR #70001');

    // Repeated sweep does not overwrite or re-search
    await sweepFailures(root, now + 1000, { landings: () => { throw Error('should not re-search'); } });
    expect(failures(root)[0]?.suspect).toBe('PR #70001');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a mass case seen only on newer-build servers names that build, and timeout leaves it open and whole', async () => {
  const root = mkdtempSync(join(tmpdir(), 'suspect-build-'));
  try {
    const now = Date.parse('2026-12-27T12:00:00Z');
    for (let i = 0; i < 200; i++) {
      recordFleetOutcome('beta_only_new_build', {
        kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:beta',
        observedAt: now - 3600_000, fleetTotal: 400, fleetServer: 'srv-new', fleetBuild: 'b2',
      }, root, now, `beta-${i}`, { git: () => ({ status: 1, stdout: '' }) });
    }
    await sweepFailures(root, now, {
      serverBuilds: () => [
        { server: 'srv-old', build: 'b1', order: 1 },
        { server: 'srv-new', build: 'b2', order: 2 },
      ],
    });
    expect(failures(root)[0]?.suspect).toBe('build b2');

    const rootTimeout = mkdtempSync(join(tmpdir(), 'suspect-timeout-'));
    try {
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('gamma_timeout', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:gamma',
          observedAt: now - 3600_000, fleetTotal: 400, fleetServer: 'srv-1',
        }, rootTimeout, now, `gamma-${i}`, { git: () => ({ status: 1, stdout: '' }) });
      }
      await sweepFailures(rootTimeout, now, {
        landings: () => new Promise(() => {}),
        suspectTimeoutMs: 20,
      });
      const row = failures(rootTimeout)[0]!;
      expect(row.closed).toBeUndefined();
      expect(row.suspect).toBeUndefined();
      expect(row.count).toBe(200);
      expect(row.mass).toBe('count');
    } finally { rmSync(rootTimeout, { recursive: true, force: true }); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('records whose pull request is over, or whose repair measured green, end together; a later report, an open one and a running repair stay', async () => {
  const root = mkdtempSync(join(tmpdir(), 'over-'));
  try {
    const now = Date.parse('2026-12-30T01:00:00Z'), hour = 3_600_000, iso = (t: number) => new Date(t).toISOString();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), goals: Record<string, unknown> = {};
    const report = async (name: string, kind: 'pr' | 'test' | 'loop' | 'main-red', ref: string, goal?: { status: string; greenReceipt?: string; greenAt?: string; inboxLaunchedAt?: string }) => {
      const row = await submitFailure(`${name} exited 7`, { kind, ref, by: 'TEST', evidence: `Error: ${name} exited 7` }, root, now - 2 * hour);
      if (!goal) return row.id;
      goals[`G-${name}`] = { id: `G-${name}`, why: 'failure-inbox ' + row.id, at: iso(now - hour), ...goal };
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row, status: 'routed', routed: now - hour, goalId: `G-${name}` }) + '\n');
      return row.id;
    };
    const id = {
      landed: await report('landed', 'pr', '101'), closed: await report('closed', 'pr', '102'), later: await report('later', 'pr', '103'), lateMerge: await report('late merge', 'pr', '106'),
      open: await report('open', 'pr', '104'), running: await report('running', 'pr', '105', { status: 'placed' }),
      service: await report('service of #101', 'loop', '101'), main: await report('main after #101', 'main-red', '#101'),
      green: await report('green', 'test', 'src/a.test.ts > green', { status: 'done', greenReceipt: 'test green a.jsonl', greenAt: iso(now - hour), inboxLaunchedAt: iso(now - 2 * hour) }),
      again: await report('again', 'test', 'src/a.test.ts > again', { status: 'done', greenReceipt: 'test green b.jsonl', greenAt: iso(now - 3 * hour) }),
    };
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
    const asked: number[][] = [], ends = new Map([[101, { state: 'MERGED', closedAt: iso(now - hour), mergeCommit: { oid: 'abc' } }], [106, { state: 'MERGED', closedAt: iso(now - 3 * hour) }], [102, { state: 'CLOSED', closedAt: iso(now - hour) }], [103, { state: 'CLOSED', closedAt: iso(now - 3 * hour) }]]);
    const facts = { openPrs: () => new Set([104]), prStates: (n: readonly number[]) => { asked.push([...n]); return ends; } };
    const row = (key: keyof typeof id) => failures(root).find(r => r.id === id[key])!;
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 1, facts)).toBe(1);   // the bound of one sweep
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, facts)).toBe(2);
    expect([row('landed'), row('closed'), row('green')].map(r => [r.status, r.proof])).toEqual([['closed', 'PR merged #101'], ['closed', 'pr-closed #102'], ['closed', 'test green a.jsonl']]);
    expect([row('landed').over, row('landed').repairPrs]).toEqual([{ sweep: iso(now), at: iso(now - hour), commit: 'abc' }, [101]]);
    expect(row('green').launched).toBe(now - 2 * hour);   // when its repair started stays on the record
    expect((['later', 'lateMerge', 'open', 'running', 'again', 'service', 'main'] as const).filter(key => row(key).closed !== undefined)).toEqual([]);
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, facts)).toBe(0);
    expect(asked.at(-1)).not.toContain(104); expect(asked).toHaveLength(2);   // the one reported after its end is not asked about again
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, { openPrs: () => null, prStates: () => { throw Error('no list, no question'); } })).toBe(0);
    // one command takes a whole sweep back, and the next sweeps leave those records alone
    expect(reopenSweep('2026-01-01T00:00:00.000Z', root)).toEqual([]);
    expect(reopenSweep(iso(now), root).sort()).toEqual([id.landed, id.closed, id.green].sort());
    expect([row('landed').closed, row('landed').proof, row('landed').status]).toEqual([undefined, undefined, 'routed']);
    expect(endWhatIsOver(root, now + 1, inboxSnapshot(root), 9, facts)).toBe(0);
    await sweepFailures(root, now + 2, { brain: async () => 'P0 medium STRUCTURAL', register() {}, ...facts });
    expect([row('landed'), row('green')].map(r => r.closed)).toEqual([undefined, undefined]);
    appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...row('landed'), status: 'closed', closed: now + 3, proof: 'PR merged #101' }) + '\n');
    const again = await submitFailure('landed exited 7', { kind: 'pr', ref: '101', by: 'TEST', evidence: 'Error: landed exited 7' }, root, now + 1000);
    expect([again.id === id.landed, again.status]).toEqual([false, 'new']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a failure that the sweep has just made structural stays open when its pull request has landed; one seen once ends', async () => {
  const root = mkdtempSync(join(tmpdir(), 'over-struct-'));
  try {
    const now = Date.parse('2026-12-30T01:00:00Z'), hour = 3_600_000, registered: string[] = [];
    const report = (name: string, ref: string, at: number) => submitFailure(`${name} exited 7`, { kind: 'pr', ref, by: 'TEST', evidence: `Error: ${name} exited 7` }, root, at);
    for (let n = 4; n > 1; n--) await report('repeats', '201', now - n * hour);
    await report('once', '202', now - 2 * hour);
    const end = { state: 'MERGED', closedAt: new Date(now - hour).toISOString() };
    await sweepFailures(root, now, { brain: async () => 'P0 medium STRUCTURAL', register: (_, cell) => { registered.push(cell.id); }, openPrs: () => new Set([1]), prStates: () => new Map([[201, end], [202, end]]) });
    const row = (ref: string) => failures(root).find(r => r.ref === ref)!;
    expect([row('201').count, row('201').structCell, row('201').closed, row('201').over]).toEqual([3, 'FAIL-STRUCT-' + row('201').id, undefined, undefined]);
    expect(registered).toContain(row('201').structCell!);
    expect([row('202').status, row('202').proof]).toEqual(['closed', 'PR merged #202']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

for (const routed of [false, true]) test(`the walk keeps a structural failure and a report after the merge open, ${routed ? 'already with a repair' : 'just reported'}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'walk-over-'));
  try {
    const now = Date.parse('2026-12-30T01:00:00Z'), hour = 3_600_000, asked: number[] = [];
    const report = (name: string, ref: string, at: number) => submitFailure(`${name} exited 7`, { kind: 'pr', ref, by: 'TEST', evidence: `Error: ${name} exited 7` }, root, at);
    for (let n = 4; n > 1; n--) await report('repeats', '201', now - n * hour);
    await report('before the merge', '202', now - 2 * hour); await report('after the merge', '203', now - 1000);
    if (routed) for (const r of failures(root)) appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...r, status: 'routed', routed: now - 1000, verdict: 'STRUCTURAL', owner: 'RECOVERY', priority: 'P1', cell: 'CELL-' + r.ref }) + '\n');
    mkdirSync(join(root, 'land-graph'), { recursive: true }); writeFileSync(join(root, 'land-graph/cell-link-state.json'), JSON.stringify({ done: { 201: 1, 202: 1, 203: 1 } }));
    mkdirSync(join(root, 'loop-agents/judge-butler'), { recursive: true }); writeFileSync(join(root, 'loop-agents/judge-butler/pr-facts.json'), '{}');
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register() {}, prState: (n: number) => { asked.push(n); return { state: 'MERGED', closedAt: new Date(now - hour).toISOString() }; } };
    const row = (ref: string) => failures(root).find(r => r.ref === ref)!;
    await sweepFailures(root, now, helpers); await sweepFailures(root, now + 60_000, helpers);
    expect([row('201').structCell !== undefined, row('201').closed, row('203').closed]).toEqual([true, undefined, undefined]);
    expect([row('202').status, row('202').proof]).toEqual(['closed', 'PR merged #202']);
    expect(asked.filter(n => n === 203).length).toBeLessThanOrEqual(2);   // once a sweep at most
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a failure seen once ends with the landing of the goal it stopped; seen again it is the same record; without a landing it stays', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-try-'));
  try {
    const now = Date.parse('2026-12-31T01:00:00Z'), hour = 3_600_000, iso = (t: number) => new Date(t).toISOString();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), goals: Record<string, unknown> = {};
    const fail = (name: string, source: string, at: number) => recordFleetOutcome(`${name} stopped`, { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: `fleet:${name}`, evidence: `Error: ${name}` }, root, at, JSON.stringify([source, `G-${name}`]));
    const id = Object.fromEntries(['landed', 'closed', 'before', 'bare', 'runs', 'twice'].map((name, i) => {
      goals[`G-${name}`] = { id: `G-${name}`, at: iso(now - hour), status: name === 'runs' ? 'placed' : 'done', ...(name === 'bare' ? {} : { pr: 301 + i }) };
      return [name, fail(name, 'b1', now - 3 * hour)];
    })) as Record<string, string>;
    fail('twice', 'b2', now - 3 * hour);
    goals[`FU-RECOVERY-${id.landed}`] = { id: `FU-RECOVERY-${id.landed}`, status: 'verified', at: iso(now) };   // its repair never started
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
    const asked: number[][] = [], end = (state: string, at: number) => ({ state, closedAt: iso(at) });
    const facts = { openPrs: () => new Set([1]), prStates: (n: readonly number[]) => { asked.push([...n].sort()); return new Map([[301, end('MERGED', now - hour)], [302, end('CLOSED', now - hour)], [303, end('MERGED', now - 5 * hour)]]); } };
    const row = (name: string) => failures(root).find(r => r.id === id[name])!;
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, facts)).toBe(1);
    expect(asked).toEqual([[301, 302, 303]]);
    expect([row('landed').proof, row('landed').over?.once, row('landed').repairPrs]).toEqual(['PR merged #301', 301, undefined]);
    expect(['closed', 'before', 'bare', 'runs', 'twice'].filter(name => row(name).closed !== undefined)).toEqual([]);
    expect([endWhatIsOver(root, now, inboxSnapshot(root), 9, facts), asked.length]).toEqual([0, 1]);   // each pull request is asked for once
    expect(fail('landed', 'b7', now + hour)).toBe(id.landed!);
    expect([row('landed').closed, row('landed').count, row('landed').proof, row('landed').over]).toEqual([undefined, 2, undefined, undefined]);
    expect(endWhatIsOver(root, now + hour, inboxSnapshot(root), 9, facts)).toBe(0);   // seen twice: a landing is no answer any more
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a failure seen once whose own repair measured green ends, also while the goal it stopped has not landed', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-try-green-'));
  try {
    const now = Date.parse('2026-12-31T01:00:00Z'), hour = 3_600_000, dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    recordFleetOutcome('src/a.test.ts > one failed', { kind: 'test', ref: 'src/a.test.ts > one', goalId: 'FU-MAIN-A', by: 'fleet-conductor', evidence: 'Error: x' }, root, now - 3 * hour, JSON.stringify(['b1', 'G-1']));
    const green = `test green ${'a'.repeat(40)} 2 pass 0 fail`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'G-1': { id: 'G-1', status: 'done', pr: 301 }, 'FU-MAIN-A': { id: 'FU-MAIN-A', status: 'done', greenReceipt: green, greenAt: new Date(now - hour).toISOString() } }, batches: {} }));
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, { openPrs: () => new Set([301]), prStates: () => new Map() })).toBe(1);
    expect([failures(root)[0]!.proof, failures(root)[0]!.over?.once]).toEqual([green, undefined]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('the undo of a sweep gives a failure seen once back, and the next sweep leaves it', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-try-back-'));
  try {
    const now = Date.parse('2026-12-31T01:00:00Z'), hour = 3_600_000, dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const id = recordFleetOutcome('stopped', { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:x', evidence: 'Error: x' }, root, now - 3 * hour, JSON.stringify(['b1', 'G-1']));
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { 'G-1': { id: 'G-1', status: 'done', pr: 301 } }, batches: {} }));
    const facts = { openPrs: () => new Set([1]), prStates: () => new Map([[301, { state: 'MERGED', closedAt: new Date(now - hour).toISOString() }]]) };
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, facts)).toBe(1);
    expect(reopenSweep(new Date(now).toISOString(), root)).toEqual([id]);
    expect(endWhatIsOver(root, now + 1, inboxSnapshot(root), 9, facts)).toBe(0);
    expect(failures(root)[0]!.closed).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('a failure seen once ends with the landing also when it has its own repair goal that never began; a begun one and one with a board cell stay', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-try-goal-'));
  try {
    const now = Date.parse('2027-01-01T01:00:00Z'), hour = 3_600_000, iso = (t: number) => new Date(t).toISOString();
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root), goals: Record<string, unknown> = {};
    const id = Object.fromEntries(['waits', 'tried', 'placed', 'cell', 'closed'].map((name, i) => {
      const row = recordFleetOutcome(`${name} stopped`, { kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: `fleet:${name}`, evidence: `Error: ${name}` }, root, now - 3 * hour, JSON.stringify(['b1', `G-${name}`]))!;
      const goalId = `FU-RECOVERY-${row}`;
      goals[`G-${name}`] = { id: `G-${name}`, at: iso(now - hour), status: 'done', pr: 401 + i };
      goals[goalId] = { id: goalId, at: iso(now - 2 * hour), status: name === 'placed' ? 'placed' : 'verified', attempts: name === 'tried' ? 1 : 0 };
      appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...failures(root).find(r => r.id === row)!, status: 'routed', routed: now - 2 * hour, goalId, ...(name === 'cell' ? { cell: goalId } : {}) }) + '\n');
      return [name, row];
    })) as Record<string, string>;
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
    const facts = { openPrs: () => new Set([1]), prStates: (n: readonly number[]) => new Map(n.map(pr => [pr, { state: pr === 405 ? 'CLOSED' : 'MERGED', closedAt: iso(now - hour) }])) };
    const ended = () => Object.keys(id).filter(name => failures(root).find(r => r.id === id[name])!.closed !== undefined);
    expect(endWhatIsOver(root, now, inboxSnapshot(root), 9, facts)).toBe(1);
    expect(ended()).toEqual(['waits']);
    // the goal of the ended record leaves the queue; the others stay in it
    expect(reapRecoveryGoals(root, failures(root)).map(g => g.failure)).toEqual([id.waits!]);
    expect(reopenSweep(iso(now), root)).toEqual([id.waits!]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
