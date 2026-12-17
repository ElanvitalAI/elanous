import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { Database } from 'bun:sqlite';
import { goalHolds, listFires, listTriggers, openTriggerRegistry, parseTriggerRegistryPolicy, readTriggerDecl, registerTrigger, retryWindow, rollbackTrigger, shippedTriggerFiles,
  tickTriggers, triggerDeclDefaults, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';
import { readMemoStreak, resultFingerprint } from './trigger-memo.js';
import { exerciseMemoFires, type MemoBeforeTick } from '../ux-sim/sim-world/ops/loop-memo-skip-condition-fires.js';
import { exerciseTickFailReasons } from '../ux-sim/sim-world/land/TICK-FAIL-REASON-VISIBLE.js';
import { finishLaunch, loadRunTimeoutPolicy } from './trigger-launch.js';
import { idleProbe, wake } from './trigger-nodes.js';

const REPO = resolve(import.meta.dir, '../..');
let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'trigger-registry-'));
  mkdirSync(join(dir, 'seat'), { recursive: true });
  db = openTriggerRegistry(join(dir, 'state'));
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

function decl(overrides: Partial<TriggerDecl> = {}): TriggerDecl {
  return { graphId: 'g-retro', file: 'graphs/triggers/g.yaml', owner: 'OWNER-X', cron: '10 * * * *',
    // 출처: RFC-loop-agents-graph-runner-topology §19b — fixture-only policy literals (independent of DEFAULT_POLICY).
    goal: { kind: 'file-mtime', path: '{seatState}/retro-{date}.md' }, goalDeadlineMin: 20, maxAttempts: 2, backoffSec: [300],
    cutoverAfter: 2, staleAfterMin: 20, timeZone: 'Asia/Seoul', ...overrides };
}

describe('registration', () => {
  test('same declaration twice is one row; a changed declaration is refused without update', () => {
    expect(registerTrigger(db, decl()).created).toBe(true);
    expect(registerTrigger(db, decl()).created).toBe(false);
    expect(listTriggers(db)).toHaveLength(1);
    expect(() => registerTrigger(db, decl({ cron: '20 * * * *' }))).toThrow('already registered with a different declaration');
    const updated = registerTrigger(db, decl({ cron: '20 * * * *' }), { update: true });
    expect(updated.updated).toBe(true);
    expect(updated.row.cron).toBe('20 * * * *');
  });

  test('install inventory finds nested triggers, dedicated shims, and broken registered files', () => {
    const graphs = join(dir, 'graphs');
    mkdirSync(join(graphs, 'triggers'), { recursive: true });
    mkdirSync(join(graphs, 'release', 'rocket'), { recursive: true });
    const broken = join(graphs, 'release', 'broken.yaml');
    writeFileSync(join(graphs, 'triggers', 'shim.yaml'), 'loop: { from_agent: sim-owner }\n');
    writeFileSync(join(graphs, 'triggers', 'recipes.yaml'), 'recipes: []\n');
    writeFileSync(join(graphs, 'release', 'rocket', 'rocket.yml'), 'loop: { trigger: { cron: invalid } }\n');
    writeFileSync(join(graphs, 'release', 'graph.yaml'), 'loop: { title: ordinary }\n');
    // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB: an events-only trigger is an event-door subscriber, not a registry row — never selected
    writeFileSync(join(graphs, 'release', 'subscriber.yaml'), 'graph_id: sub\nloop: { trigger: { events: [release.failed] } }\n');
    writeFileSync(broken, 'unclosed: [\n');
    expect(shippedTriggerFiles(dir, new Set([broken]))).toEqual([
      'graphs/release/broken.yaml',
      'graphs/release/rocket/rocket.yml',
      'graphs/triggers/shim.yaml',
    ]);
  });

  test('recording an existing trigger’s agent identity preserves its registration', () => {
    const declaration = readTriggerDecl('graphs/triggers/guardian.yaml', REPO);
    const { loopAgent, ...legacy } = declaration;
    expect(loopAgent).toBe('guardian');
    const initial = registerTrigger(db, legacy, { now: new Date('2026-11-27T00:00:00Z') }).row;
    const refreshed = registerTrigger(db, declaration).row;
    expect(refreshed).toMatchObject({ loopAgent: 'guardian', registeredAt: initial.registeredAt, stage: initial.stage });
    expect(() => registerTrigger(db, { ...declaration, loopAgent: 'other-agent' })).toThrow('different declaration');
  });

  test('a legacy path starts in shadow, none starts live', () => {
    expect(registerTrigger(db, decl({ legacy: { kind: 'schedule', id: 'old-1' } })).row.stage).toBe('shadow');
    expect(registerTrigger(db, decl({ graphId: 'g-new' })).row.stage).toBe('live');
  });

  test('the Phase 1 graphs declare condition triggers, owner, goal and a legacy marker (op-retro · op-idle-triage absorbed 11-26)', () => {
    expect(existsSync(join(REPO, 'graphs/triggers/op-retro.yaml'))).toBe(false);
    expect(existsSync(join(REPO, 'graphs/triggers/op-idle-triage.yaml'))).toBe(false);
    expect(readTriggerDecl('graphs/triggers/op-pulse.yaml', REPO).absorbs).toEqual(['op-retro']);
    expect(readTriggerDecl('graphs/triggers/board-steward.yaml', REPO).absorbs).toEqual(['op-idle-triage']);
    const bulletin = readTriggerDecl('graphs/triggers/op-bulletin.yaml', REPO);
    expect(bulletin.condition).toEqual({ predicate: { kind: 'state-changed', parts: ['landed-count', 'hands-up-count'] },
    // 출처: RFC-loop-agents-graph-runner-topology §19b — literals copied from the graph YAML declarations under test.
      cooldownMin: 15, maxWaitMin: 30, onMaxWait: 'fire' });
    expect(bulletin.goal.path).toBe('{seatState}/OPS/BULLETIN-NOW.md');
  });

  test('shared YAML reader preserves legacy graph fields, aliases and trigger defaults', () => {
    const file = join(dir, 'legacy.yaml');
    writeFileSync(file, `graph_id: legacy-trigger
loop:
  owner: OP
  trigger: { cron: '  0 * * * *  ' }
  goal: &goal { kind: file-mtime, path: 'msb1' }
other_graph_metadata: *goal
nodes:
  - { node_id: legacy, kind: not-a-template-kind }
`);
    const result = readTriggerDecl(file, dir);
    expect(result.graphId).toBe('legacy-trigger');
    expect(result.cron).toBe('0 * * * *');
    expect(result.goal).toEqual({ kind: 'file-mtime', path: 'msb1' });
    // Legacy trigger policy defaults, asserted independently of DEFAULT_POLICY.
    expect(result.maxAttempts).toBe(3);
    expect(result.goalDeadlineMin).toBe(20);
    expect(result.backoffSec).toEqual([60, 300]);
    // 대표 11-29 14:0x «그림자 모드 웬만해서는 만들지 마세요» — no declared cutover_after = live from the first tick.
    expect(result.cutoverAfter).toBe(0);
    expect(result.staleAfterMin).toBe(30);
  });

  test('the defaults pack is refused when malformed (no silent default)', () => {
    // 출처: 내부 문서 `LOOP-GRAPH-CORE` D30 — fixture-only pack literals (independent of graphs/policies/trigger-registry.yaml).
    expect(() => parseTriggerRegistryPolicy('version: 2\ndefaults: {}\n')).toThrow('version must be 1');
    expect(() => parseTriggerRegistryPolicy('version: 1\ndefaults: { goal_deadline_min: 20, max_attempts: 3, backoff_sec: [60], stale_after_min: 30 }\n'))
      .toThrow('defaults.cutover_after');
    expect(() => parseTriggerRegistryPolicy('version: 1\ndefaults: { goal_deadline_min: 20, max_attempts: 3, backoff_sec: [], cutover_after: 0, stale_after_min: 30 }\n'))
      .toThrow('backoff_sec');
    expect(parseTriggerRegistryPolicy('version: 1\ndefaults: { goal_deadline_min: 5, max_attempts: 1, backoff_sec: [9], cutover_after: 4, stale_after_min: 7 }\n'))
      .toEqual({ goalDeadlineMin: 5, maxAttempts: 1, backoffSec: [9], cutoverAfter: 4, staleAfterMin: 7 }); // 출처: 내부 문서 `LOOP-GRAPH-CORE` D30 — fixture echo
  });

  test('memo refuses malformed settings and reads the policy cap and watcher freshness independently', () => {
    const pack = 'version: 1\ndefaults: { goal_deadline_min: 5, max_attempts: 1, backoff_sec: [9], cutover_after: 4, stale_after_min: 7 }\n';
    expect(() => parseTriggerRegistryPolicy(pack + 'memo: { enabled: true, k: 1 }')).toThrow('invalid memo block');
    const memo = parseTriggerRegistryPolicy(pack + 'memo: { enabled: true, k: 2, max_skip_min: 1000, ignore_fields: [], exempt: [] }').memo;
    const watcherDeadMs = 10 * 60_000; // graphs/triggers/watchers-check-agent.yaml: two five-minute heartbeat cadences
    expect(memo?.maxSkipMs).toBe(60_000_000);
    expect(memo?.freshnessMs).toBe(watcherDeadMs);
  });

  test('rail exemptions match the shipped graph IDs only', () => {
    const exempt = triggerDeclDefaults().memo!.exempt;
    const matches = (id: string) => exempt.some(glob => glob.match(id));
    for (const id of ['rail', 'rail-watch', 'rail-on-condition', 'rail-canary-agent']) expect(matches(id)).toBe(true);
    for (const id of ['guardrail-x', 'trail-x']) expect(matches(id)).toBe(false);
  });

  test('memo streak stops at cap saturation with 500 finished launches', () => {
    const insert = db.query(`INSERT INTO graph_trigger_launches
      (run_id, graph_id, window, attempt, launch_key, graph_path, started_at, timeout_sec, status, ended_at, result_fp, input_json)
      VALUES (?, 'memo-long', ?, 1, ?, 'graph.yaml', ?, 1, 'done', ?, 'same', '{}')`);
    db.transaction(() => {
      for (let i = 0; i < 500; i++) {
        const at = new Date(i * 60_000).toISOString();
        insert.run(String(i), at, at, at, at);
      }
    })();
    const queries: number[] = [];
    const query = db.query.bind(db);
    const observed = { query: (sql: string) => {
      const statement = query(sql);
      return {
        all: (...args: Array<string | number>) => {
          const rows = statement.all(...args);
          queries.push(rows.length);
          return rows;
        },
        *iterate(...args: Array<string | number>) {
          for (const row of statement.iterate(...args)) {
            queries.push(1);
            yield row;
          }
        },
      };
    } } as unknown as Database;
    expect(readMemoStreak(observed, 'memo-long', 2, 8 * 60_000)).toMatchObject({ interval: 60_000, streak: 4 });
    expect(queries).toEqual([3, 1]);
  });

  test('cutover_after: 0 is a valid declaration; a declared N is kept', () => {
    const zero = join(dir, 'zero.yaml');
    writeFileSync(zero, `graph_id: zero-trigger
loop:
  owner: OP
  trigger: { cron: '*/5 * * * *' }
  goal: { kind: file-mtime, path: '/tmp/zero' }
  legacy: { kind: marker, path: '/tmp/zero-marker' }
  cutover_after: 0
`);
    expect(readTriggerDecl(zero, dir).cutoverAfter).toBe(0);
    const three = join(dir, 'three.yaml');
    writeFileSync(three, `graph_id: three-trigger
loop:
  owner: OP
  trigger: { cron: '*/5 * * * *' }
  goal: { kind: file-mtime, path: '/tmp/three' }
  cutover_after: 3
`);
    expect(readTriggerDecl(three, dir).cutoverAfter).toBe(3);
  });

  test('shared YAML reader rejects malformed and duplicate mappings', () => {
    const file = join(dir, 'syntax.yaml');
    writeFileSync(file, 'graph_id: one\ngraph_id: two\n');
    expect(() => readTriggerDecl(file, dir)).toThrow();
    writeFileSync(file, 'graph_id: [\n');
    expect(() => readTriggerDecl(file, dir)).toThrow();
  });

  test('a trigger with both or neither of cron and condition is refused', () => {
    const both = join(dir, 'both.yaml');
    writeFileSync(both, 'graph_id: both\nloop:\n  owner: OP\n  trigger:\n    cron: "0 * * * *"\n    condition: { predicate: { kind: minute-at-least, minute: 5 } }\n  goal: { kind: file-mtime, path: x }\n');
    expect(() => readTriggerDecl(both, dir)).toThrow('exactly one of cron | condition');
    const badPred = join(dir, 'bad.yaml');
    writeFileSync(badPred, 'graph_id: bad\nloop:\n  owner: OP\n  trigger:\n    condition: { predicate: { kind: prose-match, text: done } }\n  goal: { kind: file-mtime, path: x }\n');
    expect(() => readTriggerDecl(badPred, dir)).toThrow('prose-match is not a known predicate');
  });

  test('a graph without a checkable goal is refused', () => {
    const file = join(dir, 'nogoal.yaml');
    writeFileSync(file, 'graph_id: nogoal\nloop:\n  owner: OP\n  trigger:\n    cron: "0 * * * *"\n');
    expect(() => readTriggerDecl(file, dir)).toThrow('without a checkable done-when is refused');
  });
});

describe('goal predicate', () => {
  test('file-mtime holds only when the file changed inside the window', () => {
    const vars = { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') };
    const file = join(dir, 'seat', 'retro-20261125.md');
    const window = '2026-11-25T09:10:00.000Z';
    expect(goalHolds(decl(), window, vars).ok).toBe(false);
    writeFileSync(file, 'x');
    utimesSync(file, new Date('2026-11-25T09:00:00Z'), new Date('2026-11-25T09:00:00Z'));
    expect(goalHolds(decl(), window, vars).ok).toBe(false);
    utimesSync(file, new Date('2026-11-25T09:12:00Z'), new Date('2026-11-25T09:12:00Z'));
    expect(goalHolds(decl(), window, vars).ok).toBe(true);
  });
});

describe('trigger nodes', () => {
  test('wake in shadow writes a receipt and never posts', () => {
    const posts: string[][] = [];
    const out = wake({ graphId: 'op-retro', runId: 'r1', input: { stage: 'shadow', window: '2026-11-25T09:10:00.000Z', shadowDir: join(dir, 'sh') },
      nodeInput: { from: 'OP', to: 'OP', body: 'retro now' } }, { post: args => { posts.push(args); return { status: 0, stdout: '', stderr: '' }; } });
    expect(out.outcome).toBe('ok');
    expect(posts).toHaveLength(0);
    const receipt = JSON.parse(readFileSync(join(dir, 'sh', '2026-11-25T09_10_00.000Z.json'), 'utf8'));
    expect(receipt.wouldPost.to).toBe('OP');
    expect(receipt.wouldPost.body).toContain('retro now');
  });

  test('wake live posts once and a failed post is outcome fail', () => {
    const posts: string[][] = [];
    const ok = wake({ input: { stage: 'live', window: 'w' }, nodeInput: { from: 'OP', to: 'OP', body: 'b' } },
      { post: args => { posts.push(args); return { status: 0, stdout: 'msg#7', stderr: '' }; } });
    expect(ok.outcome).toBe('ok');
    expect(posts[0]!.slice(0, 6)).toEqual(['msg', 'post', '--from', 'OP', '--to', 'OP']);
    const bad = wake({ input: { stage: 'live', window: 'w' }, nodeInput: { from: 'OP', to: 'OP', body: 'b' } },
      { post: () => ({ status: 3, stdout: '', stderr: 'store locked' }) });
    expect(bad).toEqual({ outcome: 'fail', error: 'msg post exit 3: store locked' });
  });

  test('idle-probe records one ledger line per call with idle or busy', () => {
    const vars = { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') };
    const act = join(dir, 'seat', 'act.md');
    writeFileSync(act, 'x');
    utimesSync(act, new Date('2026-11-25T09:00:00Z'), new Date('2026-11-25T09:00:00Z'));
    const node = { seat: 'OP', idle_min: 30, activity: ['{seatState}/act.md'], ledger: '{stateRoot}/idle.jsonl' };
    expect(idleProbe({ input: { window: 'w1', vars }, nodeInput: node }, new Date('2026-11-25T09:10:00Z')).outcome).toBe('busy');
    expect(idleProbe({ input: { window: 'w2', vars }, nodeInput: node }, new Date('2026-11-25T09:40:00Z')).outcome).toBe('idle');
    const lines = readFileSync(join(dir, 'state', 'idle.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(lines.map(l => [l.window, l.verdict])).toEqual([['w1', 'busy'], ['w2', 'idle']]);
  });
});

describe('manual retry and rollback', () => {
  test('retry re-arms only an exception window; rollback re-enables legacy before shadow', async () => {
    registerTrigger(db, decl({ legacy: { kind: 'schedule', id: 'old-1' } }));
    db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at) VALUES ('g-retro', 'w-x', 'shadow', 'exception', 2, 'now')`).run();
    expect(retryWindow(db, 'g-retro', 'w-missing')).toBe(false);
    expect(retryWindow(db, 'g-retro', 'w-x', new Date('2026-11-25T00:00:00Z'))).toBe(true);
    expect(listFires(db, 'g-retro')[0]!.status).toBe('retry-wait');
    db.query(`UPDATE graph_trigger_registry SET stage = 'live', shadow_successes = 2`).run();
    const calls: string[] = [];
    const row = await rollbackTrigger(db, 'g-retro', { now: () => new Date(), vars: { seatState: dir, stateRoot: dir },
      scheduleAction: async (action, id) => { calls.push(`${action}:${id}`); } });
    expect(calls).toEqual(['enable:old-1']);
    expect([row.stage, row.shadowSuccesses]).toEqual(['shadow', 0]);
  });
});

describe('crash recovery', () => {
  test('a running claim that never reports is failed after the goal deadline plus grace', async () => {
    registerTrigger(db, decl({ maxAttempts: 1 }));
    db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at) VALUES ('g-retro', '2026-11-25T08:10:00.000Z', 'live', 'running', 1, '2026-11-25T08:10:05.000Z')`).run();
    const cards: string[] = [];
    const deps: TriggerTickDeps = { now: () => new Date('2026-11-25T08:45:00Z'), vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
      runGraph: async () => ({ status: 'done', runId: 'x' }), postCard: async (owner, body) => { cards.push(`${owner}|${body}`); return 'c1'; },
      scheduleAction: async () => {} };
    const events = await tickTriggers(db, deps, { only: 'g-retro' });
    expect(events.some(e => e.event === 'exception' && e.window === '2026-11-25T08:10:00.000Z')).toBe(true);
    expect(cards[0]).toContain('OWNER-X|[graph-trigger exception] g-retro');
    expect(cards[0]).toContain('never reported');
    expect(existsSync(join(dir, 'state', 'graph-trigger-registry.db'))).toBe(true);
  });
});

describe('independent trigger cadence', () => {
  test('a subsequent scheduled tick on another connection fires the next land window while the first is pending', async () => {
    registerTrigger(db, decl({ graphId: 'a-slow' }));
    registerTrigger(db, decl({ graphId: 'z-land', cron: '*/2 * * * *' }));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let clock = new Date('2026-11-25T09:10:00Z');
    const calls: string[] = [];
    const deps: TriggerTickDeps = {
      now: () => clock, vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
      runGraph: async (row, input, runId) => { calls.push(`${row.graphId}:${input.window}`); if (row.graphId === 'a-slow') await gate; return { status: 'done', runId }; },
      postCard: async () => 'card', scheduleAction: async () => {},
    };
    const first = tickTriggers(db, deps);
    const nextDb = openTriggerRegistry(join(dir, 'state'));
    try {
      clock = new Date('2026-11-25T09:12:00Z');
      await tickTriggers(nextDb, deps);
      expect(calls).toEqual(['a-slow:2026-11-25T09:10:00.000Z', 'z-land:2026-11-25T09:10:00.000Z', 'z-land:2026-11-25T09:12:00.000Z']);
    } finally { nextDb.close(); release(); await first; }
  });

  test('land starts while an earlier runner is pending; overlapping ticks dedupe and wait for their work', async () => {
    registerTrigger(db, decl({ graphId: 'a-slow' }));
    registerTrigger(db, decl({ graphId: 'z-land' }));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    const deps: TriggerTickDeps = {
      now: () => new Date('2026-11-25T09:10:00Z'),
      vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
      runGraph: async (row, _input, runId) => { calls.push(row.graphId); if (row.graphId === 'a-slow') await gate; return { status: 'done', runId }; },
      postCard: async () => 'card', scheduleAction: async () => {},
    };
    let settled = false;
    const first = tickTriggers(db, deps).finally(() => { settled = true; });
    try {
      expect(calls).toEqual(['a-slow', 'z-land']);
      await tickTriggers(db, deps);
      expect(calls).toEqual(['a-slow', 'z-land']);
      expect(settled).toBe(false);
    } finally { release(); await first; }
    expect(listFires(db, 'a-slow')[0]!.status).toBe('dispatched');
    expect(listFires(db, 'z-land')[0]!.status).toBe('dispatched');
  });

  for (const status of ['done', 'failed'] as const) test(`late ${status} from a stale attempt cannot overwrite recovery`, async () => {
    registerTrigger(db, decl({ graphId: 'slow', maxAttempts: 2 }));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let clock = new Date('2026-11-25T09:10:00Z');
    const deps: TriggerTickDeps = {
      now: () => clock, vars: { seatState: join(dir, 'seat'), stateRoot: join(dir, 'state') },
      runGraph: async (_row, _input, runId) => { await gate; return { status, runId }; },
      postCard: async () => 'card', scheduleAction: async () => {},
    };
    const first = tickTriggers(db, deps);
    try {
      clock = new Date('2026-11-25T09:45:00Z');
      await tickTriggers(db, deps);
      expect(listFires(db, 'slow').find(f => f.window === '2026-11-25T09:10:00.000Z')!.status).toBe('retry-wait');
    } finally { release(); await first; }
    const recovered = listFires(db, 'slow').find(f => f.window === '2026-11-25T09:10:00.000Z')!;
    expect(recovered.status).toBe('retry-wait');
    expect(recovered.error).toContain('never reported');
  });
});

test('every trigger command recipe resolves to a command in recipes.yaml', () => {
  const root = join(REPO, 'graphs/triggers');
  const recipes = parse(readFileSync(join(root, 'recipes.yaml'), 'utf8')) as Record<string, { command?: string }>;
  const missing: string[] = [];
  for (const file of readdirSync(root).filter(file => file.endsWith('.yaml') && file !== 'recipes.yaml')) {
    const graph = parse(readFileSync(join(root, file), 'utf8')) as { nodes?: { node_id: string; recipe?: string }[] };
    for (const node of graph.nodes ?? []) {
      if (!node.recipe?.startsWith('cmd:')) continue;
      const name = node.recipe.slice('cmd:'.length);
      if (!Object.hasOwn(recipes, name) || !recipes[name]?.command?.trim()) {
        missing.push(`${file}:${node.node_id} (${node.recipe})`);
      }
    }
  }
  expect(missing).toEqual([]);
});

describe('launch memo by fire cause', () => {
  test('a new state edge fires after three identical results', async () => {
    const result = await exerciseMemoFires(join(dir, 'predicate'), 'predicate', 6);
    expect(result.fired.map(({ cause }) => cause)).toEqual(['predicate', 'predicate', 'predicate', 'predicate']);
    expect(result.skipped).toEqual([]);
    expect(result.rows[0]).toMatchObject({ cause: 'predicate', status: 'dispatched' });
  });

  test('a max-wait fire on the same trigger is memo-skipped after three identical results', async () => {
    const result = await exerciseMemoFires(join(dir, 'max-wait'), 'max-wait', 6);
    expect(result.fired.map(({ cause }) => cause)).toEqual(['predicate', 'max-wait', 'max-wait']);
    expect(result.skipped).toEqual([expect.objectContaining({ event: 'memo-skipped', cause: 'max-wait' })]);
    expect(result.rows[0]).toMatchObject({ cause: 'max-wait', status: 'memo-skipped' });
  });

  test('cron fires are memo-skipped after three identical results', async () => {
    const result = await exerciseMemoFires(join(dir, 'cron'), 'cron', 6);
    expect(result.fired.map(({ cause }) => cause)).toEqual(['cron', 'cron', 'cron']);
    expect(result.skipped).toEqual([expect.objectContaining({ event: 'memo-skipped', cause: 'cron' })]);
    expect(result.rows[0]).toMatchObject({ cause: 'cron', status: 'memo-skipped' });
  });

  for (const change of ['unchanged', 'revived', 'down-again', 'aged-out'] as const) test(`outer memo: ${change}`, async () => {
    const outer = readTriggerDecl('graphs/triggers/homeostasis-outer-run-doctor.yaml', REPO);
    const root = join(dir, change);
    const result = await exerciseMemoFires(root, 'cron', 6, false, minute => {
      const writeBeat = (path: string, at: string) => {
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, '{}');
        utimesSync(path, new Date(at), new Date(at));
      };
      const path = join(root, 'state/loop-agents/run-doctor/last-tick.json');
      if (minute === 0) writeBeat(path, change === 'aged-out' ? '2026-12-06T23:50:30Z' : '2026-12-06T23:00:00Z');
      if (minute === 5 && (change === 'revived' || change === 'down-again')) {
        writeBeat(path, change === 'revived' ? '2026-12-07T00:05:00Z' : '2026-12-06T23:50:30Z');
      }
    }, outer);
    expect(result.rows.find(row => row.window === '2026-12-07T00:06:00.000Z')?.status)
      .toBe(change === 'unchanged' ? 'memo-skipped' : 'dispatched');
  });

  // Review #43832: a graph change breaks the memo when the digest OR the mtime differs (any direction); legacy rows run once.
  // Windows 0/2/4 fire with the same result; window 6 is the first memo-eligible one. Each case edits the world at minute 5.
  const graphChange = (edit: (world: Parameters<MemoBeforeTick>[1]) => void): MemoBeforeTick => (minute, world) => { if (minute === 5) edit(world); };
  const sixth = (result: Awaited<ReturnType<typeof exerciseMemoFires>>) => result.rows.find(row => row.window === '2026-12-07T00:06:00.000Z');

  test('memo: new content with the old mtime restored runs in the next window', async () => {
    const result = await exerciseMemoFires(join(dir, 'edit-keep-mtime'), 'cron', 6, false, graphChange(({ graphPath, graphMtime }) => {
      writeFileSync(graphPath, 'graph_id: sim-memo\n# edited\n');
      utimesSync(graphPath, graphMtime, graphMtime);
    }));
    expect(result.skipped).toEqual([]);
    expect(result.fired).toHaveLength(4);
    expect(sixth(result)?.status).toBe('dispatched');
  });

  test('memo: same content with the mtime moved into the past runs in the next window', async () => {
    const result = await exerciseMemoFires(join(dir, 'mtime-back'), 'cron', 6, false, graphChange(({ graphPath, graphMtime }) => {
      const past = new Date(graphMtime.getTime() - 3_600_000);
      utimesSync(graphPath, past, past);
    }));
    expect(result.skipped).toEqual([]);
    expect(sixth(result)?.status).toBe('dispatched');
  });

  test('memo: nothing changed is still memo-skipped', async () => {
    const result = await exerciseMemoFires(join(dir, 'unchanged'), 'cron', 6, false, graphChange(() => {}));
    expect(result.fired).toHaveLength(3);
    expect(result.skipped).toEqual([expect.objectContaining({ event: 'memo-skipped', cause: 'cron' })]);
    expect(sixth(result)?.status).toBe('memo-skipped');
  });

  test('memo: a legacy launch row without a graph digest is not skipped', async () => {
    const result = await exerciseMemoFires(join(dir, 'legacy-hash'), 'cron', 6, false, graphChange(({ db }) => {
      db.query('UPDATE graph_trigger_launches SET graph_hash = NULL, graph_mtime = NULL').run();
    }));
    expect(result.skipped).toEqual([]);
    expect(sixth(result)?.status).toBe('dispatched');
  });

  test('collection bypasses the memo alarm for predicate rows and treats old rows as max-wait', async () => {
    const known = await exerciseMemoFires(join(dir, 'known'), 'predicate-failure', 4);
    const legacy = await exerciseMemoFires(join(dir, 'legacy'), 'legacy-row', 4);
    expect(known.alarms).toEqual([]);
    expect(legacy.alarms).toEqual([expect.objectContaining({ event: 'outcome-alarm', cause: 'max-wait' })]);
    expect(legacy.rows[0]?.cause).toBeUndefined();
  });
});

// LAND-TICK-FAIL-REASON-VISIBLE (C2): the repeated-failure card names the last launch's reason — or says no-reason aloud.
describe('outcome alarm carries the failure why', () => {
  test('two failed land ticks through the shipped wrapper recipe → one card ending «· why: tick: exit 3: <stderr last line, masked>»', async () => {
    const result = await exerciseTickFailReasons(join(dir, 'tick-why'), { tick: 'loud', windows: 2 });
    const alarms = result.cards.filter(card => card.body.startsWith('[graph-outcome alarm]'));
    expect(alarms).toHaveLength(1);
    expect(alarms[0]!.to).toBe('TRAIN-MANAGER'); // graphs/triggers/land-graph.yaml loop.owner (OP 12-15 05:1x · A = TRAIN-MANAGER)
    expect(alarms[0]!.body).toStartWith('[graph-outcome alarm] sim-land-tick: same failure across 2 launches · fingerprint ');
    expect(alarms[0]!.body).toEndWith(' · why: tick: exit 3: land graph: ledger locked by pid 4242 · credential ghp_***');
    expect(result.launches.map(launch => launch.error)).toEqual([
      'tick: exit 3: land graph: ledger locked by pid 4242 · credential ghp_***',
      'tick: exit 3: land graph: ledger locked by pid 4242 · credential ghp_***',
    ]);
  });

  test('review core#10.0: the same failure with another pid and duration has the same result fingerprint · another rc does not', () => {
    const state = (rc: number, why: string) => ({ path: ['tick', 'failed'], nodes: [
      { nodeId: 'tick', ok: true, exit: 0, executed: true, output: JSON.stringify({ outcome: 'fail', rc, why }) + '\n' },
      { nodeId: 'failed', ok: true, exit: 0, executed: true },
    ] });
    const none = new Set<string>();
    const first = resultFingerprint(state(3, 'exit 3: ledger locked by pid 4242 after 913 ms'), none);
    expect(resultFingerprint(state(3, 'exit 3: ledger locked by pid 81234 after 17 ms'), none)).toBe(first);
    expect(resultFingerprint(state(4, 'exit 4: ledger locked by pid 4242 after 913 ms'), none)).not.toBe(first);
  });

  test('a failed launch that recorded no reason (a legacy row) → the card says «· why: no-reason» aloud', async () => {
    const root = join(dir, 'why-legacy');
    mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
    writeFileSync(join(root, 'graphs/triggers/sim-legacy-tick.yaml'), 'graph_id: sim-legacy-tick\n');
    const stateRoot = join(root, 'state');
    const reg = openTriggerRegistry(stateRoot, root);
    const cards: string[] = [];
    const start = Date.parse('2026-12-07T20:15:00Z');
    let clock = start;
    const now = () => new Date(clock);
    // 출처: RFC-loop-agents-graph-runner-topology §19b — fixture-only policy literals (one attempt per window · live at once).
    const onePerWindow: Partial<TriggerDecl> = { timeZone: 'UTC', maxAttempts: 1, backoffSec: [], cutoverAfter: 0 };
    try {
      registerTrigger(reg, decl({ graphId: 'sim-legacy-tick', file: 'graphs/triggers/sim-legacy-tick.yaml', owner: 'SIM-LAND-OWNER', cron: '*/15 * * * *',
        ...onePerWindow }), { now: new Date(start - 60_000), packageRoot: root });
      const deps: TriggerTickDeps = {
        now, vars: { stateRoot, seatState: join(root, 'seat') },
        runGraph: async () => { throw new Error('expected the detached launch path'); },
        postCard: async (to, body) => { cards.push(`${to} ${body}`); return `card-${cards.length}`; },
        scheduleAction: async () => {},
        launcher: {
          root, timeouts: loadRunTimeoutPolicy(),
          // a launch row written before reasons were recorded: failed, same result, no error text
          start: async launch => { finishLaunch(reg, launch.runId, 'failed', now().toISOString(), null, 'same-legacy-result'); return { pid: process.pid, pidStartedAt: now().toISOString() }; },
          alive: () => false, stop: () => 'runner already exited',
        },
      };
      for (const window of ['2026-12-07T20:15:00Z', '2026-12-07T20:30:00Z']) {
        clock = Date.parse(window);
        await tickTriggers(reg, deps);
        clock += 1000;
        await tickTriggers(reg, deps);
      }
    } finally { reg.close(); }
    expect(cards.filter(card => card.includes('[graph-outcome alarm]'))).toEqual([
      'SIM-LAND-OWNER [graph-outcome alarm] sim-legacy-tick: same failure across 2 launches · fingerprint same-legacy-result · why: no-reason',
    ]);
  });
});
