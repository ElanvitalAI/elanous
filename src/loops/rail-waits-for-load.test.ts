import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from './trigger-registry.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { railLedgerRun } from '../cli/rail-ledger-cli.js';
import { OpsValueStore } from '../kit/ops-values/store.js';

test.each(['falls', 'maximum', 'restart', 'policy', 'urgent', 'urgent-merge', 'main-red', 'unreadable', 'overlap', 'urgent-during-wait', 'named-then-urgent', 'other-graph', 'asked', 'asked-decision', 'ledger-broken', 'value-broken'] as const)('real rail request: %s', async (scene) => {
  const root = mkdtempSync(join(tmpdir(), 'rail-load-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-qb', 'main'); writeFileSync(join(repo, 'README.md'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD'); mkdirSync(join(repo, 'src')); writeFileSync(join(repo, 'src', 'sample.ts'), 'export const a = 1;'); git('add', '.'); git('commit', '-qm', 'landing'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const head = git('rev-parse', 'HEAD'); mkdirSync(join(root, 'land-rail')); writeFileSync(join(root, 'land-rail', 'main-status.json'), JSON.stringify({ status: 'green', head, checkedAt: new Date().toISOString(), failingChecks: [] }));
    const railDir = join(root, 'rail'); mkdirSync(railDir); const desired = '{"sentinel":true}\n'; writeFileSync(join(railDir, 'DESIRED.json'), desired);
    let starts = 0, loadReads = 0, load = 98, clock = Date.now();
    let db = openTriggerRegistry(root);
    try {
      const decl = readTriggerDecl('graphs/ops/rail.yaml', resolve('.'));
      const graphId = scene === 'other-graph' ? 'other-graph' : decl.graphId;
      registerTrigger(db, { ...decl, graphId }, { now: new Date(clock - 1000) });
      mkdirSync(join(root, 'loops'), { recursive: true });
      writeFileSync(join(root, 'loops', 'trigger-events.jsonl'), JSON.stringify({ id: 'request-1', at: new Date(clock).toISOString(), topic: 'rail.now', why: scene === 'main-red' ? 'main ratchet repair #1' : scene === 'urgent-merge' ? 'CEO urgent #1' : 'ordinary', actor: scene === 'asked' || scene === 'asked-decision' ? 'OP' : 'test', ...(['urgent', 'urgent-merge', 'main-red'].includes(scene) ? { urgent_sha: head } : {}) }) + '\n');
      const deps: TriggerTickDeps = {
        now: () => new Date(clock), vars: { stateRoot: root, seatState: root }, railLoad5: () => { loadReads++; if (scene === 'unreadable') throw new Error('unreadable'); return load; },
        probes: { ...defaultConditionProbes(), now: () => new Date(clock) },
        runGraph: async (_decl, _input, runId) => {
          await railLedgerRun(['fake-install'], { stateRoot: root, installedCommit: () => base, env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'graph:rail-on-landing/GUARDIAN' }, out: () => {}, err: () => {}, spawn: () => { starts++; return 0; } }, { pinRepo: repo, railDir });
          return { status: 'done', runId };
        },
        postCard: async () => 'card', scheduleAction: async () => {},
      };
      if (scene === 'asked-decision') { // the ask is older; the request that is waiting is the one the decision sent for it
        clock += 60_000; db.query('UPDATE graph_trigger_conditions SET last_fire_at = ?').run(new Date(clock - 30_000).toISOString());
        db.query('INSERT OR IGNORE INTO graph_trigger_conditions (graph_id, last_fire_at) VALUES (?, ?)').run(graphId, new Date(clock - 30_000).toISOString());
        appendFileSync(join(root, 'loops', 'trigger-events.jsonl'), JSON.stringify({ id: 'request-2', at: new Date(clock).toISOString(), topic: 'rail.now', why: 'ops landing', actor: 'graph:rail-on-landing/GUARDIAN' }) + '\n');
      }
      if (scene === 'named-then-urgent') { // a request for named servers and a named commit stays first, and the urgent one behind it lets it start at once
        const at = (n: number) => new Date(clock + n).toISOString(), events = join(root, 'loops', 'trigger-events.jsonl');
        writeFileSync(events, [{ id: 'named', at: at(0), topic: 'rail.now', why: 'approved', actor: 'test', hosts: 'one', expected_sha: base }, { id: 'urgent', at: at(1000), topic: 'rail.now', why: 'CEO urgent #1', actor: 'test', urgent_sha: head }]
          .map(row => JSON.stringify(row) + '\n').join(''));
        clock += 2000;
      }
      if (scene === 'ledger-broken') db.run('CREATE TABLE rail_load_wait_ledger (other TEXT)');
      if (scene === 'value-broken') { mkdirSync(join(root, 'nexus'), { recursive: true }); writeFileSync(join(root, 'nexus', 'world.db'), 'not a database'); } // the shipped value counts then
      const events = await tickTriggers(db, deps, { only: graphId });
      if (scene === 'other-graph') {
        expect(loadReads).toBe(0);
        expect(events.some(event => event.event === 'load-held')).toBe(false);
      } else if (scene === 'urgent' || scene === 'urgent-merge' || scene === 'main-red' || scene === 'unreadable' || scene === 'named-then-urgent' || scene.startsWith('asked') || scene === 'ledger-broken') {
        expect(starts).toBe(1);
        expect(events.some(event => event.event === 'load-wait-failed')).toBe(scene === 'ledger-broken');
        if (scene === 'named-then-urgent') expect(JSON.parse(String((db.query('select event_input from graph_trigger_fires').get() as { event_input: string }).event_input))).toMatchObject({ hosts: 'one', expected_sha: base });
        if (scene === 'named-then-urgent') { // and the urgent one runs next, once
          for (const [minutes, count] of [[2, 2], [2, 2]] as const) { clock += minutes * 60_000; await tickTriggers(db, deps, { only: graphId }); expect(starts).toBe(count); }
          expect(JSON.parse(String((db.query('select event_input from graph_trigger_fires order by window desc').get() as { event_input: string }).event_input))).toMatchObject({ urgent_sha: head, why: 'CEO urgent #1' });
          expect(db.query('select distinct reason from rail_load_wait_ledger').all()).toEqual([{ reason: 'urgent' }]);
          return;
        }
        if (scene !== 'unreadable' && scene !== 'ledger-broken') expect(db.query('select reason, waited_min from rail_load_wait_ledger').all()).toEqual([{ reason: scene.startsWith('asked') ? 'asked by OP' : 'urgent', waited_min: 0 }]);
        if (scene === 'unreadable') expect(db.query('select reason from rail_load_wait_ledger').get()).toEqual({ reason: 'load not read' });
      } else {
        expect(events).toContainEqual(expect.objectContaining({ event: 'load-held' }));
        expect(starts).toBe(0);
        expect(readFileSync(join(railDir, 'DESIRED.json'), 'utf8')).toBe(desired);
        expect(listFires(db, 'rail', 10)).toHaveLength(0);
        clock += 60_000; await tickTriggers(db, deps, { only: 'rail' });
        expect(db.query('select * from rail_load_wait_ledger').all()).toHaveLength(1);
        if (scene === 'urgent-during-wait') {
          clock += 60_000;
          appendFileSync(join(root, 'loops', 'trigger-events.jsonl'), JSON.stringify({ id: 'request-urgent', at: new Date(clock).toISOString(), topic: 'rail.now', why: 'CEO urgent #1', actor: 'test', urgent_sha: head }) + '\n');
          await tickTriggers(db, deps, { only: 'rail' });
          expect(starts).toBe(1);
          // the run got the urgent commit, not the older ordinary request
          expect(String((db.query('select event_input from graph_trigger_fires').get() as { event_input: string }).event_input)).toContain(head);
          return;
        }
        if (scene === 'falls') { load = 70; clock += 60_000; }
        if (scene === 'maximum' || scene === 'restart' || scene === 'overlap' || scene === 'value-broken') {
          clock += 19 * 60_000;
          if (scene === 'overlap') appendFileSync(join(root, 'loops', 'trigger-events.jsonl'), JSON.stringify({ id: 'request-2', at: new Date(clock).toISOString(), topic: 'rail.now', why: 'another request', actor: 'test' }) + '\n');
          if (scene === 'restart') { db.close(); db = openTriggerRegistry(root); }
          await tickTriggers(db, deps, { only: 'rail' });
          expect(starts).toBe(0);
          clock += 20 * 60_000;
        }
        if (scene === 'policy') {
          const store = OpsValueStore.open(root);
          if (!store) throw new Error('Failed to open ops value store');
          try { store.set('rail-on-landing.yaml#load5_max', 120, 'test', 'test', null, new Date(clock).toISOString()); } finally { store.close(); }
          clock += 60_000;
        }
        await tickTriggers(db, deps, { only: 'rail' });
        // An unreadable value ledger holds no request back. Since #54921 the run itself installs nothing then: it cannot see which commits to pass by.
        expect(db.query('select count(*) n from graph_trigger_fires').get()).toEqual({ n: 1 });
        expect(starts).toBe(scene === 'value-broken' ? 0 : 1);
        if (scene === 'value-broken') expect(readFileSync(join(root, 'stage-ledger/rail.jsonl'), 'utf8')).toContain('pass-by ops ledger unreadable');
        const rows = db.query('select reason, waited_min from rail_load_wait_ledger order by rowid').all() as Array<{ reason: string; waited_min: number }>;
        expect(rows).toHaveLength(2);
        if (scene === 'maximum' || scene === 'restart') expect(rows[1]).toEqual({ reason: 'waited maximum', waited_min: 40 });
      }
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
