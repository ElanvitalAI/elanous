// The shipped CLI tick, trigger declaration, event door, stage ledger and git probes; only graph execution is played.
import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Command } from 'commander';
import { registerTriggerCommands } from './trigger-cli.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage } from './trigger-registry.js';
import { OpsValueStore } from '../kit/ops-values/store.js';
import { installLag } from '../kit/pipeline-check/install-lag.js';

const scenes = ['lag-settled', 'lag-open', 'commit-missing', 'commit-contained', 'commit-in-why', 'failed', 'named', 'partial', 'unreadable', 'free-text', 'after', 'human', 'lag-unreadable', 'another-urgent', 'behind-after-drop', 'busy-then-settled'];
test.each(scenes)('answered request via CLI tick: %s', async scene => {
  const root = mkdtempSync(join(tmpdir(), 'answered-rail-'));
  const oldHome = process.env.HOME, oldGit = process.env.ELANOUS_FED_GIT_DIR;
  const originalLog = console.log;
  try {
    process.env.HOME = root;
    const repo = join(root, 'repo'); mkdirSync(repo); process.env.ELANOUS_FED_GIT_DIR = repo;
    let clock = Date.now();
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: new Date(clock - 7 * 60_000).toISOString(), GIT_COMMITTER_DATE: new Date(clock - 7 * 60_000).toISOString() } }).trim();
    git('init', '-qb', 'main'); writeFileSync(join(repo, 'a'), 'base'); git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'a'), 'head'); git('commit', '-qam', 'head'); const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', head);
    if (scene === 'lag-open') { // the oldest uninstalled main commit is 75 minutes old
      writeFileSync(join(repo, 'a'), 'old'); git('add', '.');
      execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'old'], { env: { ...process.env, GIT_AUTHOR_DATE: new Date(clock - 75 * 60_000).toISOString(), GIT_COMMITTER_DATE: new Date(clock - 75 * 60_000).toISOString() } });
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    }
    const state = join(root, 'state'), db = openTriggerRegistry(state);
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', resolve('.')), { now: new Date(clock - 30 * 60_000) }); setTriggerStage(db, 'rail', 'live', new Date(clock - 30 * 60_000));
    const store = OpsValueStore.open(state); if (store) { store.set('rail-on-landing.yaml#load5_max', 10000, 'test', 'test', null, new Date(clock).toISOString()); store.close(); }
    const asked = new Date(clock - 17 * 60_000).toISOString(), ended = new Date(clock - 60_000).toISOString();
    const why = scene === 'free-text' ? 'please install' : scene === 'commit-in-why' ? `main-red repair ${base}` : scene.startsWith('commit') || scene === 'another-urgent' ? 'security repair' : 'ops_install_lag_min over 60';
    const urgent = scene === 'commit-missing' ? head : scene === 'commit-contained' || scene === 'another-urgent' ? base : undefined;
    const request = { id: 'request-1', at: scene === 'after' ? new Date(clock - 30_000).toISOString() : asked, topic: 'rail.now', actor: scene === 'human' ? 'OP' : 'TC', why, ...(urgent ? { urgent_sha: urgent } : {}) };
    mkdirSync(join(state, 'loops'), { recursive: true });
    const requests = [request, ...(['another-urgent', 'behind-after-drop'].includes(scene) ? [{ id: 'request-2', at: new Date(clock - 16 * 60_000).toISOString(), topic: 'rail.now', actor: 'TC', why: 'security repair', urgent_sha: head }] : [])];
    writeFileSync(join(state, 'loops/trigger-events.jsonl'), requests.map(r => JSON.stringify(r)).join('\n') + '\n');
    mkdirSync(join(state, 'stage-ledger'), { recursive: true });
    const installed = ['commit-missing', 'another-urgent', 'lag-settled', 'busy-then-settled', 'behind-after-drop'].includes(scene) ? base : head;
    const shared = { stage: 'rail', id: 'install-1', actor: 'RAIL', reason: 'install', path: 'rail', subject: 'hq' };
    const rows = [{ ...shared, phase: 'request', at: new Date(clock - 20 * 60_000).toISOString(), meta: { kind: 'rail', target: installed, ...(scene === 'named' ? { namedHosts: true } : {}) } },
      { ...shared, phase: 'result', at: ended, outcome: scene === 'failed' ? 'lost' : 'done', meta: { rc: scene === 'failed' ? 1 : 0, ...(scene === 'partial' ? { failedHosts: [{ host: 'x', detail: 'failed' }] } : {}) } }];
    writeFileSync(join(state, 'stage-ledger/rail.jsonl'), scene === 'unreadable' ? 'broken\n' : rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    let starts = 0; const logs: string[] = []; console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    const tick = async () => {
      const command = new Command().exitOverride();
      registerTriggerCommands(command.command('loop'), { root: resolve('.'), stateRoot: state, now: () => new Date(clock), runLiveness: async () => ({ alive: true, startedAt: new Date(clock - 120_000).toISOString(), why: 'test run' }), railInstallLag: ms => scene === 'lag-unreadable' ? null : installLag(ms, repo, ['lag-open', 'lag-settled', 'busy-then-settled', 'behind-after-drop'].includes(scene) ? base : head), probes: { ...defaultConditionProbes(), now: () => new Date(clock), facts: () => ({ 'rail.askSpacing': false }) }, launcher: null, hqGate: null, isolate: null, outcomes: {}, runGraph: async (_d, _i, runId) => { starts++; return { status: 'done', runId }; }, postCard: async () => 'card' });
      await command.parseAsync(['loop', 'trigger', 'tick', '--only', 'rail', '--state-root', state], { from: 'user' });
      return JSON.parse(logs.at(-1)!) as { events: { event: string; detail?: string }[] };
    };
    if (scene === 'behind-after-drop') {
      // First select the lag request; the urgent one arrives immediately after the drop.
      writeFileSync(join(state, 'loops/trigger-events.jsonl'), JSON.stringify(request) + '\n');
      const first = await tick(); expect(starts).toBe(0); expect(first.events.some(e => e.event === 'answered-dropped')).toBe(true);
      writeFileSync(join(state, 'loops/trigger-events.jsonl'), requests.map(r => JSON.stringify(r)).join('\n') + '\n');
      clock += 60_000; const second = await tick(); expect(starts).toBe(1); expect(second.events.some(e => e.event === 'answered-dropped')).toBe(false);
      db.close(); return;
    }
    if (scene === 'busy-then-settled') {
      db.run("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, run_id, updated_at) VALUES ('rail', ?, 'live', 'running', 1, 'busy', ?)", [new Date(clock - 120_000).toISOString(), new Date(clock - 120_000).toISOString()]);
      const busy = await tick();
      expect(starts).toBe(0); expect(busy.events.some(e => e.event === 'answered-dropped')).toBe(false);
      db.run("UPDATE graph_trigger_fires SET status = 'done' WHERE run_id = 'busy'"); clock += 1000;
    }
    const first = await tick();
    const drop = ['lag-settled', 'commit-contained', 'commit-in-why', 'busy-then-settled'].includes(scene);
    if (drop) {
      expect(starts).toBe(0);
      expect(first.events.filter(e => e.event === 'answered-dropped')).toEqual([expect.objectContaining({ detail: expect.stringContaining('request request-1') })]);
      expect(first.events.find(e => e.event === 'answered-dropped')?.detail).toContain('install install-1');
      clock += 60_000; const second = await tick(); expect(starts).toBe(0); expect(second.events.filter(e => e.event === 'answered-dropped')).toHaveLength(0);
    } else {
      expect(starts).toBe(1); expect(first.events.some(e => e.event === 'answered-dropped')).toBe(false);
      clock += 60_000; await tick(); expect(starts).toBe(1);
    }
    db.close();
  } finally { console.log = originalLog; if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome; if (oldGit === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = oldGit; rmSync(root, { recursive: true, force: true }); }
});
