// Synthetic DR observations enter the real pulse. Each tick reopens memory and the trigger registry.
import { afterEach, setDefaultTimeout, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { drFromTsv, loadBoardPolicy, tailReceipt } from '../../../kit/res-organs/situation-board-live.js';
import type { DrIn } from '../../../kit/res-organs/situation-board.js';
import { listFires, listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from '../../../loops/trigger-registry.js';

// R-TST17: multi-tick simulations reopen the full guardian and its on-disk ledgers.
setDefaultTimeout(60_000);
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const policy = loadBoardPolicy();
const golden = policy.dr.find(d => d.id === 'golden-image')!;
const backup = policy.dr.find(d => d.id === 'backup-rpo')!;
const ledger = 'ts_kst\tboot_test\n2026-12-15 09:00:00\tok\n';
const old = drFromTsv(ledger, golden)!;
const start = '2026-12-19T09:00:00+09:00';
function scene(graph: string, stage: 'retired' | 'live' | 'missing', epoch = start, cap = policy.drDailyCap) {
  const root = mkdtempSync(join(tmpdir(), 'dr-doors-'));
  roots.push(root);
  const registry = <T>(fn: (db: ReturnType<typeof openTriggerRegistry>) => T) => {
    const db = openTriggerRegistry(root);
    try { return fn(db); } finally { db.close(); }
  };
  if (stage !== 'missing') registry(db => {
    registerTrigger(db, readTriggerDecl('graphs/triggers/' + graph + '.yaml', process.cwd()));
    setTriggerStage(db, graph, stage);
  });
  const posts = new Map<string, string>();
  const tick = (minutes: number, sample: DrIn = old) => {
    const now = new Date(Date.parse(epoch) + minutes * 60_000);
    const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
    memory.setLevel('L1', 'OP', 'DR scene', now);
    const pulse = runResidentPulse({
      stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
      credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {},
      heavy: () => { throw new Error('no heavy view'); },
      post(key, to, body) { if (key.startsWith('guardian-board:') || key.startsWith('fire:guardian:dr:')) posts.set(key, to + body); return 1; },
      situation: () => ({ policy: { ...policy, drDailyCap: cap }, input: { nowMs: now.getTime(), hosts: [], lanes: [], freezes: [], spots: [],
        llm: [], mail: [], dr: [sample], ruleValues: {}, seen: {} } }),
    });
    return pulse.elan?.situation?.ladder.join(' ');
  };
  const fires = () => registry(db => listFires(db, graph));
  const attempts = () => registry(db => db.query('SELECT status FROM guardian_dr_repairs ORDER BY at').values().flat());
  return { tick, fires, registry, attempts, posts };
}

test('golden RED revives once, survives restart, verifies the new boot test', () => {
  const s = scene('hq-golden-daily', 'retired');
  expect(s.tick(0)).toContain('queued');
  expect(s.registry(db => listTriggers(db)[0]?.stage)).toBe('live');
  expect(s.tick(1)).toContain('awaiting ledger');
  expect(s.fires()).toHaveLength(1);
  expect(s.attempts()).toEqual(['pending']);
  const receipt = drFromTsv(ledger + '2026-12-19 09:09:00\tok\n', golden)!;
  expect(s.tick(10, receipt)).toContain('awaiting ledger');
  expect(s.tick(74, receipt)).toContain('awaiting ledger');
  expect(s.attempts()).toEqual(['pending']);
  expect(s.tick(75, receipt)).toContain('verified');
  expect(s.attempts()).toEqual(['verified']);
  expect(s.posts.size).toBe(0);
});

test('failed bake overrides a recent good row, revive only during release', () => {
  const s = scene('hq-golden-daily', 'retired', '2026-12-19T05:00:00+09:00');
  const failed = drFromTsv(ledger + '2026-12-19 03:00:00\tok\n2026-12-19 04:00:00\tskip\n', golden)!;
  expect(s.tick(0, failed)).toContain('revived');
  expect(s.registry(db => listTriggers(db)[0]?.stage)).toBe('live');
  expect(s.fires()).toHaveLength(0);
  expect(s.tick(120, failed)).toContain('queued');
  expect(s.attempts()).toEqual(['pending']);
});

test('backup RPO queues the tail and verifies a new SAME receipt', () => {
  const s = scene('hq-backup-chain-tail', 'live');
  const red: DrIn = { id: backup.id, status: 'measured', at: old.at, since: old.at, ok: false };
  expect(s.tick(0, red)).toContain('queued');
  expect(s.fires()).toHaveLength(1);
  const receiptAt = tailReceipt('2026-12-19 09:00\ttail\t-\t-\t0\t0\tSAME\n');
  const recovered: DrIn = { ...red, ok: true, at: '2026-12-19T00:00:17.000Z', receiptAt };
  expect(s.tick(3, recovered)).toContain('awaiting ledger');
  expect(s.tick(19, recovered)).toContain('awaiting ledger');
  expect(s.attempts()).toEqual(['pending']);

  expect(s.tick(20, recovered)).toContain('verified');
  expect(s.attempts()).toEqual(['verified']);
  s.tick(21, recovered);
  expect(s.attempts()).toEqual(['verified']);
  expect(s.fires()).toHaveLength(1);
  expect(s.posts.size).toBe(0);
});

test('two refused repairs produce one card and exhaust the daily cap', () => {
  const s = scene('hq-golden-daily', 'missing');
  s.tick(0);
  expect(s.posts.size).toBe(0);
  s.tick(policy.remeasureMin);
  expect([...s.posts.values()]).toEqual([expect.stringContaining('OP[Guardian DR]')]);
  s.tick(120);
  expect(s.posts.size).toBe(1);
  expect(s.attempts()).toEqual(['failed', 'failed']);
});

test('a smaller policy cap persists until the next KST day', () => {
  const s = scene('hq-golden-daily', 'missing', start, 1);
  s.tick(0);
  expect(s.tick(60)).toContain('daily cap');
  expect(s.attempts()).toHaveLength(1);
  expect(s.posts.size).toBe(0);
  s.tick(15 * 60);
  expect(s.attempts()).toHaveLength(2);
  expect(s.posts.size).toBe(1);
});

test('child exits without a receipt twice, then one escalation', () => {
  const s = scene('hq-golden-daily', 'live');
  s.tick(0);
  const exit = () => s.registry(db => db.run("UPDATE graph_trigger_fires SET status='exception'"));
  exit();
  s.tick(90);
  expect(s.posts.size).toBe(0);
  expect(s.fires()).toHaveLength(2);
  exit();
  s.tick(180);
  expect(s.attempts()).toEqual(['failed', 'failed']);
  expect(s.posts.size).toBe(1);
});

test('ledger scene recorder satisfies the real TypeScript context', async () => {
  const ts = (await import('typescript')).default;
  const file = 'src/ux-sim/sim-world/supervisors/scene-author-ae67184b7587e2054fee8dea-rest-remaining.ts';
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  expect(config.error).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  const program = ts.createProgram([file], { ...parsed.options, incremental: false, noEmit: true });
  const source = program.getSourceFile(file);
  expect(source).toBeDefined();
  const diagnostics = program.getSemanticDiagnostics(source!);
  expect(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' '))).toEqual([]);
}, 90_000);

test('registered ledger scene preserves its recorded events on both engines', async () => {
  const { readFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'ledger-scene-'));
  roots.push(root);
  const packRoot = join(process.cwd(), 'src/ux-sim/worlds');
  const id = 'SCENE-AUTHOR-AE67184B7587E2054FEE8DEA-REST-REMAINING';
  const result = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'both', only: id,
    runDir: root, packRoot, expectFile: join(packRoot, 'expect/supervisors/scene-author-ae67184b7587e2054fee8dea-rest-remaining.json'), expectBaseFile: null });
  expect(result.rows.map(row => row.verdict)).toEqual(['pass', 'pass']);
  for (const engine of ['legacy', 'graph']) {
    const events = readFileSync(join(root, `${id}@${engine}`, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.find(event => event.kind === 'shared-rows')?.data).toEqual({ same: [true, true] });
    expect(events.find(event => event.kind === 'cut-line')?.data).toEqual({ refused: true, unchanged: true });
    expect(events.find(event => event.kind === 'zero-copies')?.data).toEqual({
      writePaths: ['recordWorldEvents', 'recordWorldEventsWith', 'decideWorldEvents'], copyChecks: [true, true, true], copies: 0,
    });
    expect(events.find(event => event.kind === 'concurrent-writes')?.data.lines).toBe(40);
  }
}, 60_000);
