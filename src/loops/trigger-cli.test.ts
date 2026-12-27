import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loopCronLogPath } from './loop-log.js';
import { simCli } from '../ux-sim/in-process-cli.js';
import { Command } from 'commander';
import { registerTriggerCommands, tickDeps, triggerTickCommand, TRIGGER_DECLARATION_DRIFT_LOG, TRIGGER_TICK_LOOP_ID } from './trigger-cli.js';
import { openMsgStore } from '../msg/msg-store.js';
import { listGraphRuns } from '../graph-runner/runner.js';
import { openTriggerRegistry, registerTrigger, requestFire, triggerDeclDefaults, type TriggerDecl } from './trigger-registry.js';

let dir: string;
let logs: string[];
const origLog = console.log;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'trigger-cli-')); logs = []; console.log = (...a: unknown[]) => { logs.push(a.join(' ')); }; });
afterEach(() => { console.log = origLog; rmSync(dir, { recursive: true, force: true }); });

function program(schedules: Array<{ id: string; command: string; command_full: string }>, calls: Array<Record<string, unknown>>): Command {
  const p = new Command().exitOverride();
  const loop = p.command('loop');
  registerTriggerCommands(loop, { root: '/repo/root', stateRoot: dir, configDir: '/cfg/u1', scheduleManage: async args => {
    calls.push(args);
    if (args.action === 'list') return { schedules };
    return { created: 'line' };
  } });
  return p;
}

test('list shows recorded skips per hour in text after a manual re-arm', async () => {
  const now = new Date('2026-12-07T10:00:00Z');
  const at = now.toISOString();
  const graphId = 'memo-status';
  const db = openTriggerRegistry(dir);
  try {
    const { goalDeadlineMin, maxAttempts, backoffSec, cutoverAfter, staleAfterMin } = triggerDeclDefaults();
    registerTrigger(db, { graphId, file: 'graphs/memo-status.yaml', owner: 'SIM-OWNER', cron: '*/5 * * * *',
      timeZone: 'UTC', goal: { kind: 'file-mtime', path: 'goal' }, goalDeadlineMin, maxAttempts, backoffSec, cutoverAfter, staleAfterMin });
    db.query(`INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, updated_at, memo_skipped_at)
      VALUES (?, ?, 'live', 'memo-skipped', 0, ?, ?)`).run(graphId, at, at, at);
    expect(requestFire(db, graphId, now)).toEqual({ window: at });
    const p = new Command().exitOverride();
    registerTriggerCommands(p.command('loop'), { stateRoot: dir, now: () => now });
    await p.parseAsync(['loop', 'trigger', 'list'], { from: 'user' });
    expect(logs[0]?.split('\t').at(-1)).toBe('skipped/h');
    expect(logs[1]?.split('\t').at(-1)).toBe('1');
    expect(logs[1]?.split('\t').slice(-3)).toEqual(['1200000', '599999', '1']);
    const result = await simCli(['--config-dir', dir, 'loop', 'trigger', 'list', '--state-root', dir, '--json'], {
      mode: 'spawn', stateRoot: dir, injectTestFlag: false, allowPaths: [['loop', 'trigger', 'list']],
    });
    expect({ code: result.exitCode, stderr: result.stderr }).toMatchObject({ code: 0 });
    expect(JSON.parse(result.stdout)).toEqual([expect.objectContaining({
      graphId, memo: { policyMaxSkipMs: 1_200_000, effectiveMaxSkipMs: 599_999 },
    })]);
  } finally { db.close(); }
});

test('tick command is one crontab line carrying the universe and the registry marker', () => {
  expect(triggerTickCommand('/repo/root', '/state/u1', '/bin/bun', '/cfg/u1'))
    .toBe('cd /repo/root && /bin/bun bin/elanous.mjs --config-dir /cfg/u1 loop trigger tick --state-root /state/u1 --if-stale 100 --json >/dev/null 2>&1 # elanous-loop=graph-trigger-tick');
});

test('a full trigger tick polls feed watches and starts the subscribed graph once across ticks', async () => {
  const root = join(dir, 'repo');
  const graphs = join(root, 'graphs');
  const watches = join(graphs, 'feed-watches');
  mkdirSync(watches, { recursive: true });
  mkdirSync(join(graphs, 'triggers'));
  writeFileSync(join(graphs, 'recipes.yaml'), '{}\n');
  writeFileSync(join(watches, 'news.yaml'), [
    'graph_id: news', 'feed:', '  subscriptions:',
    '    - { source: rss, id: offline, target: fake://rss/offline }',
    '    - { source: rss, id: blog, target: fake://rss/blog }',
  ].join('\n'));
  writeFileSync(join(watches, 'broken.yaml'), 'feed: [\n');
  writeFileSync(join(graphs, 'digest.yaml'), [
    'graph_id: digest', 'version: 1', 'entry_node: done', 'terminal_nodes: [done]',
    'nodes:', '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', 'edges: []',
    'triggers:', '  event: { from: news, on: feed.rss.item }',
  ].join('\n'));
  const p = new Command().exitOverride();
  registerTriggerCommands(p.command('loop'), {
    root, stateRoot: dir, launcher: null,
    feedTransport: { async fetch(target) {
      if (target === 'fake://rss/offline') throw new Error('Source offline');
      return '<rss><channel><item><guid>story-1</guid></item></channel></rss>';
    } },
  });
  const args = ['loop', 'trigger', 'tick', '--json'];
  const feedResults = () => {
    const log = readFileSync(loopCronLogPath(TRIGGER_TICK_LOOP_ID, dir), 'utf8');
    return JSON.parse(log.trim().split('\n').at(-1)!).feeds;
  };
  await p.parseAsync(args, { from: 'user' });
  expect(feedResults()).toEqual(expect.arrayContaining([
    expect.objectContaining({ watchId: 'news', emitted: [{ event: 'feed.rss.item', dedupeKey: 'story-1' }],
      errors: [{ subscriptionId: 'offline', error: 'Source offline' }] }),
    expect.objectContaining({ file: join(watches, 'broken.yaml'), error: expect.any(String) }),
  ]));
  await p.parseAsync(args, { from: 'user' });
  expect(feedResults()).toContainEqual(expect.objectContaining({ watchId: 'news', emitted: [],
    errors: [{ subscriptionId: 'offline', error: 'Source offline' }] }));
  expect(listGraphRuns(dir).runs.map(({ graphId, status }) => [graphId, status])).toEqual([['digest', 'done']]);
});

test('a waiting feed graph leaves regular triggers and later feed deliveries free to run', async () => {
  const root = join(dir, 'repo');
  const graphs = join(root, 'graphs');
  const watches = join(graphs, 'feed-watches');
  mkdirSync(watches, { recursive: true });
  mkdirSync(join(graphs, 'triggers'));
  const entered = join(dir, 'entered');
  const release = join(dir, 'release');
  writeFileSync(join(graphs, 'recipes.yaml'), [
    'wait:', '  command: |', '    if grep -q slow-story "$ELANOUS_GRAPH_CONTEXT"; then',
    `      touch "${entered}"`,
    `      while [ ! -f "${release}" ]; do sleep 0.01; done`,
    '    fi',
  ].join('\n'));
  writeFileSync(join(watches, 'news.yaml'), [
    'graph_id: news', 'feed:', '  subscriptions:',
    '    - { source: rss, id: blog, target: fake://rss/blog }',
  ].join('\n'));
  writeFileSync(join(graphs, 'waiting.yaml'), [
    'graph_id: waiting', 'version: 1', 'entry_node: done', 'terminal_nodes: [done]',
    'nodes:', '  - { node_id: done, kind: gate, recipe: cmd:wait, max_visits: 1 }', 'edges: []',
    'triggers:', '  event: { from: news, on: feed.rss.item }',
  ].join('\n'));
  const now = new Date('2026-12-12T09:01:00Z');
  const scheduled: string[] = [];
  let laterItem = '';
  const programForTick = () => {
    const p = new Command().exitOverride();
    registerTriggerCommands(p.command('loop'), {
      root, stateRoot: dir, launcher: null, now: () => now,
      feedTransport: { fetch: async () => `<rss><channel><item><guid>slow-story</guid></item>${laterItem}</channel></rss>` },
      runGraph: async (decl, _inputs, runId) => {
        scheduled.push(decl.graphId);
        return { status: 'done', runId };
      },
    });
    return p;
  };
  const args = ['loop', 'trigger', 'tick', '--json'];
  const first = programForTick().parseAsync(args, { from: 'user' });
  try {
    for (let attempt = 0; attempt < 100 && !existsSync(entered); attempt++) await Bun.sleep(20);
    expect(existsSync(entered)).toBe(true);
    const db = openTriggerRegistry(dir, root);
    try {
      registerTrigger(db, {
        ...triggerDeclDefaults(), graphId: 'regular', file: 'graphs/regular.yaml', owner: 'SIM-OWNER',
        cron: '0 0 * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: 'goal' },
      });
      expect(requestFire(db, 'regular', now)).toEqual({ window: '2026-12-12T09:01:00.000Z' });
    } finally { db.close(); }
    laterItem = '<item><guid>fast-story</guid></item>';
    await programForTick().parseAsync(args, { from: 'user' });
    expect(scheduled).toEqual(['regular']);
    expect(listGraphRuns(dir).runs.map(({ status }) => status).sort()).toEqual(['done', 'running']);
  } finally {
    writeFileSync(release, '');
    await first;
  }
  expect(listGraphRuns(dir).runs.map(({ graphId, status }) => [graphId, status])).toEqual([
    ['waiting', 'done'], ['waiting', 'done'],
  ]);
});

test('install creates the tick entry once through the schedule CRUD; a second install is a no-op', async () => {
  const calls: Array<Record<string, unknown>> = [];
  await program([], calls).parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
  const create = calls.find(c => c.action === 'create')!;
  expect(create.cron).toBe('*/2 * * * *');
  expect(String(create.command)).toContain('--config-dir /cfg/u1 loop trigger tick');
  const again: Array<Record<string, unknown>> = [];
  await program([{ id: 'abc123', command: 'cd x && bun bin/elanous.mjs loop trigger tick', command_full: 'cd x && bun bin/elanous.mjs loop trigger tick # elanous-loop=graph-trigger-tick' }], again)
    .parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
  expect(again.map(c => c.action)).toEqual(['list']);
  expect(logs.at(-1)).toContain('"installed": false');
});

test('install recognizes an existing loop trigger tick for the same state root under any mark and reports which line it found', async () => {
  const otherMark = `*/2 * * * * /bin/hq-fence cron 'cd /r && bun bin/elanous.mjs loop trigger tick --state-root ${dir} --json' # HQ-RETURN-1205`;
  const sameRootCalls: Array<Record<string, unknown>> = [];
  await program([{ id: 'hq1', command: otherMark.slice(0, 120), command_full: otherMark }], sameRootCalls)
    .parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
  expect(sameRootCalls.map(c => c.action)).toEqual(['list']);
  const out = JSON.parse(logs.at(-1)!) as { installed: boolean; lines?: string[] };
  expect(out.installed).toBe(false);
  expect(out.lines).toEqual([otherMark]);

  const otherRoot = `*/2 * * * * bun bin/elanous.mjs loop trigger tick --state-root ${dir}-other --json # elanous-loop=graph-trigger-tick`;
  const otherRootCalls: Array<Record<string, unknown>> = [];
  await program([{ id: 'other1', command: otherRoot, command_full: otherRoot }], otherRootCalls)
    .parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
  expect(otherRootCalls.map(c => c.action)).toEqual(['list', 'create']);
});

test('install without --yes only previews', async () => {
  const calls: Array<Record<string, unknown>> = [];
  await program([], calls).parseAsync(['loop', 'trigger', 'install'], { from: 'user' });
  expect(calls.map(c => c.action)).toEqual(['list']);
  expect(logs.at(-1)).toContain('"dryRun": true');
});


test('default package root ignores cwd and schedule-registry fallback checkout', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const p = new Command().exitOverride();
  registerTriggerCommands(p.command('loop'), { stateRoot: dir, configDir: '/cfg/u1', scheduleManage: async args => {
    calls.push(args); return args.action === 'list' ? { schedules: [] } : { created: 'line' };
  } });
  await p.parseAsync(['loop', 'trigger', 'install', '--yes'], { from: 'user' });
  const cmd = String(calls.find(c => c.action === 'create')?.command);
  expect(cmd).toContain(`cd ${resolve(import.meta.dir, '../..')} &&`);
});

// LOOP-TABS-IN-SUP — `loop trigger tabs --dry-run` against an els that already has the one list tab in the declared space.
describe('loop trigger tabs — the declared space (graphs/policies/loop-tabs.yaml · GRD — GRD-SPACE-ORG-RENAME · was SUP)', () => {
  const decl = (graphId: string, owner: string): TriggerDecl => ({ graphId, file: `graphs/${graphId}.yaml`, owner, cron: '*/5 * * * *',
    goal: { kind: 'file-mtime', path: '/tmp/x' }, goalDeadlineMin: 10, maxAttempts: 1, backoffSec: [60], cutoverAfter: 1, staleAfterMin: 30 });
  const seed = (): void => { const db = openTriggerRegistry(dir); try { registerTrigger(db, decl('op-pulse', 'OP')); registerTrigger(db, decl('space-advisor-tc', 'TC')); } finally { db.close(); } };
  // OP-ELAN-VIEW-FU: the OP organ tab (auto_open in graphs/policies/organ-view.yaml) is already open in these worlds — kept, not reopened
  const ORGAN_TAB = { tab: 'o', title: 'OP', workspace: 'OP', address: 'els:wop/o/p9', command: ['eln', 'loop', 'view', 'op-organ'] };
  const lsOf = (panes: unknown[], workspaces: unknown[]) => JSON.stringify({ hosts: [], workspaces, remoteWorkspaces: [], tabs: [], panes: [...panes, ORGAN_TAB] });
  const run = async (ls: string, args: string[]): Promise<{ calls: string[][]; errors: string[] }> => {
    const calls: string[][] = [];
    const errors: string[] = [];
    const origErr = console.error;
    console.error = (...a: unknown[]) => { errors.push(a.join(' ')); };
    const prior = process.exitCode;
    try {
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root: resolve(import.meta.dir, '../..'), stateRoot: dir, hqHere: true, els: (a) => { calls.push(a); return a[0] === 'ls' ? { status: 0, stdout: ls, stderr: '' } : { status: 0, stdout: '', stderr: '' }; } });
      await p.parseAsync(['loop', 'trigger', 'tabs', ...args], { from: 'user' });
    } finally { console.error = origErr; process.exitCode = prior ?? 0; }
    return { calls, errors };
  };

  // «↻ loops (N)» counts the loop agents (graphs/loop-agents/*/agent.yaml) · «⏱ triggers (M)» the live triggers (CEO 12-01 split)
  const agentsN = (): number => { const d = resolve(import.meta.dir, '../../graphs/loop-agents'); return readdirSync(d).filter((one) => existsSync(join(d, one, 'agent.yaml'))).length; };
  test('placed in GRD: --dry-run says open 0 · close 0 («loop tabs in sync») and calls only ls', async () => {
    seed();
    // HEAL-LOOP-BODY: the auto_open HEAL view is already open in GRD in this world.
    const heal = { tab: 'h', title: 'HEAL', workspace: 'GRD', address: 'els:wgrd1/h/p3', command: [process.execPath, resolve(import.meta.dir, '../../bin/elanous.mjs'), 'loop', 'view', 'heal'] };
    const r = await run(lsOf([{ tab: 'a', title: `↻ loops (${agentsN()})`, workspace: 'GRD', address: 'els:wgrd1/a/p1' }, { tab: 'b', title: '⏱ triggers (2)', workspace: 'GRD', address: 'els:wgrd1/b/p2' }, heal], [{ id: 'wop', name: 'OP' }, { id: 'wgrd1', name: 'GRD' }]), ['--dry-run']);
    expect(logs).toEqual(['loop tabs in sync']);
    expect(r.calls).toEqual([['ls']]);
  });

  test('a tab in a wrong space: one close · one open into GRD (dry run prints, writes nothing)', async () => {
    seed();
    const r = await run(lsOf([{ tab: 'a', title: '↻ loops (2)', workspace: 'OP', address: 'els:wop/a/p1' }], [{ id: 'wop', name: 'OP' }, { id: 'wgrd1', name: 'GRD' }]), ['--dry-run']);
    expect(logs).toEqual([`open\tGRD\t↻ loops (${agentsN()})`, 'open\tGRD\t⏱ triggers (2)', 'close\ta\t↻ loops', 'open\tGRD\tHEAL (loop view heal)']);
    expect(r.calls).toEqual([['ls']]);
  });

  test('the declared space is missing from els: a named error and no close / open call', async () => {
    seed();
    const r = await run(lsOf([{ tab: 'a', title: '↻ loops (2)', workspace: 'OP', address: 'els:wop/a/p1' }], [{ id: 'wop', name: 'OP' }]), []);
    expect(r.errors).toEqual(['loop trigger: loop-tabs policy space «GRD» is not an els space (graphs/policies/loop-tabs.yaml tabs.space) — no loop tab changed']);
    expect(r.calls).toEqual([['ls']]);
  });
});

// RAIL-REGISTER-FIX (12-03): plain `register` (no --update) once threw on the first changed declaration and aborted the batch —
// 15 new triggers stayed unregistered for a day. A changed row is now skipped and named; the new rows still register.
test('register without --update: a changed declaration is skipped and named · new declarations still register', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { listTriggers } = await import('./trigger-registry.js');
  const root = join(dir, 'pkg');
  const stateRoot = join(dir, 'state');
  mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(join(root, 'graphs', 'loop-agents', 'sim-owner'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'loop-agents', 'sim-owner', 'agent.yaml'), 'id: sim-owner\n');
  const yaml = (id: string, cron: string): string => [
    `graph_id: ${id}`, 'version: 1', 'supervisors:', "  - { ref: 'loop:sim-owner@1', role: primary, scope: run }",
    'loop:', '  title: t', '  owner: OP', `  trigger: { cron: '${cron}' }`, "  goal: { kind: file-mtime, path: '/tmp/x.done' }", '',
  ].join('\n');
  const run = async (args: string[]): Promise<string[]> => {
    const errs: string[] = [];
    const origErr = console.error;
    console.error = (...a: unknown[]) => { errs.push(a.join(' ')); };
    const prior = process.exitCode;
    try {
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
      await p.parseAsync(['loop', 'trigger', 'register', ...args], { from: 'user' });
      expect(process.exitCode ?? 0).toBe(prior ?? 0);
    } finally { console.error = origErr; process.exitCode = prior ?? 0; }
    return errs;
  };
  const crons = (): string[][] => { const db = openTriggerRegistry(stateRoot); try { return listTriggers(db).map(r => [r.graphId, r.cron ?? '']).sort(); } finally { db.close(); } };
  writeFileSync(join(root, 'graphs', 'triggers', 'old-one.yaml'), yaml('old-one', '*/10 * * * *'));
  expect(await run(['--json'])).toEqual([]);
  writeFileSync(join(root, 'graphs', 'triggers', 'old-one.yaml'), yaml('old-one', '*/20 * * * *'));
  writeFileSync(join(root, 'graphs', 'triggers', 'new-one.yaml'), yaml('new-one', '*/5 * * * *'));
  expect(await run(['--json'])).toEqual(['skipped graphs/triggers/old-one.yaml (old-one): registered declaration differs — re-register with --update']);
  expect(crons()).toEqual([['new-one', '*/5 * * * *'], ['old-one', '*/10 * * * *']]);
  expect(await run(['--update', '--json'])).toEqual([]);
  expect(crons()).toEqual([['new-one', '*/5 * * * *'], ['old-one', '*/20 * * * *']]);
});

test('bulk register --update preserves retired OP triggers through unchanged and changed declarations', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { listTriggers, setTriggerStage } = await import('./trigger-registry.js');
  const root = join(dir, 'pkg');
  const stateRoot = join(dir, 'state');
  const triggers = join(root, 'graphs', 'triggers');
  mkdirSync(triggers, { recursive: true });
  mkdirSync(join(root, 'graphs', 'loop-agents', 'sim-owner'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'loop-agents', 'sim-owner', 'agent.yaml'), 'id: sim-owner\n');
  const yaml = (id: string, cron: string) => [
    `graph_id: ${id}`, "supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]",
    'loop:', '  owner: OP', `  trigger: { cron: '${cron}' }`,
    '  goal: { kind: file-mtime, path: goal.done }', '',
  ].join('\n');
  const ids = ['op-pulse', 'op-hourly-retro', 'control'];
  const write = (cron: string) => ids.forEach(id => writeFileSync(join(triggers, `${id}.yaml`), yaml(id, cron)));
  const run = async () => {
    const p = new Command().exitOverride();
    registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
    await p.parseAsync(['loop', 'trigger', 'register', '--update', '--json'], { from: 'user' });
  };
  const rows = () => { const db = openTriggerRegistry(stateRoot); try { return listTriggers(db); } finally { db.close(); } };
  write('*/5 * * * *');
  await run();
  const db = openTriggerRegistry(stateRoot);
  try { for (const id of ids.slice(0, 2)) expect(setTriggerStage(db, id, 'retired')).toBe(true); } finally { db.close(); }
  await run();
  expect(rows().map(r => [r.graphId, r.stage]).sort()).toEqual([['control', 'live'], ['op-hourly-retro', 'retired'], ['op-pulse', 'retired']]);
  write('*/10 * * * *');
  await run();
  expect(rows().map(r => [r.graphId, r.stage, r.cron]).sort()).toEqual([
    ['control', 'live', '*/10 * * * *'], ['op-hourly-retro', 'retired', '*/10 * * * *'], ['op-pulse', 'retired', '*/10 * * * *'],
  ]);
});

test('rail registration refreshes a trigger declared outside graphs/triggers', async () => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { listTriggers } = await import('./trigger-registry.js');
  const root = join(dir, 'pkg');
  const stateRoot = join(dir, 'state');
  const file = join(root, 'graphs', 'rocket', 'rocket.yaml');
  const agents = join(root, 'graphs', 'loop-agents', 'sim-owner');
  mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(join(root, 'graphs', 'rocket'), { recursive: true });
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(agents, 'agent.yaml'), 'id: sim-owner\n');
  const yaml = (lane: string) => [
    'graph_id: rocket', "supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]",
    'loop:', '  owner: OP', `  lane: ${lane}`, "  trigger: { cron: '*/5 * * * *' }",
    '  goal: { kind: file-mtime, path: rocket.done }', '',
  ].join('\n');
  const register = async (...args: string[]) => {
    const p = new Command().exitOverride();
    registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
    await p.parseAsync(['loop', 'trigger', 'register', ...args], { from: 'user' });
  };
  writeFileSync(file, yaml('think'));
  await register('graphs/rocket/rocket.yaml');
  writeFileSync(file, yaml('reflex'));
  await register('--update');
  const db = openTriggerRegistry(stateRoot);
  try {
    const [updated] = listTriggers(db);
    expect(updated).toMatchObject({ graphId: 'rocket', lane: 'reflex' });
    const malformed = 'unclosed: [\n';
    writeFileSync(file, malformed);
    const priorExit = process.exitCode;
    const priorError = console.error;
    try {
      console.error = () => {};
      await register('--update');
      expect(process.exitCode).toBe(1);
    } finally {
      console.error = priorError;
      process.exitCode = priorExit ?? 0;
    }
    const audit = readFileSync(loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot), 'utf8').trim().split('\n');
    expect(audit.map(line => JSON.parse(line))).toEqual([expect.objectContaining({
      graphId: 'rocket',
      declaredSha: new Bun.CryptoHasher('sha256').update(malformed).digest('hex').slice(0, 16),
      registrySha: updated.declSha,
      why: expect.any(String),
    })]);
    expect(listTriggers(db)).toEqual([updated]);
  } finally { db.close(); }
});

// LAND-TICK-FAIL-REASON-VISIBLE r2 (OP 12-15 05:1x): the live card door stores every graph-trigger card as an explicit request the
// owner must answer — intent request (the COS door and steward route read the raw envelope intent) ⊕ needsAck (the ack net).
test('live graph-trigger card = intent request ⊕ needsAck, addressed to the trigger owner', async () => {
  const live = tickDeps({ isolate: null, launcher: null, hqGate: null, runGraph: async () => { throw new Error('no run in this test'); },
    cutoverAfterOverride: () => undefined }, dir, dir);
  const posted = await live.postCard('TRAIN-MANAGER', '[graph-outcome alarm] land-graph: same failure across 2 launches · fingerprint f0 · why: tick: exit 3: ledger locked');
  expect(posted).toStartWith('msg#');
  const store = openMsgStore(join(dir, 'msg', 'messages.db'));
  try {
    const message = store.getMessage(Number(posted.slice('msg#'.length)));
    expect({ from: message?.from, to: message?.to, kind: message?.kind, intent: message?.intent, needsAck: message?.needsAck })
      .toEqual({ from: 'GRAPH-TRIGGER', to: 'TRAIN-MANAGER', kind: 'request', intent: 'request', needsAck: true }); // the store keeps addresses upper-case
  } finally { store.close(); }
});

// RAIL-TRIGGER-REGISTER-AUTOPSY-SUB (12-17 rail 912e7037: trigger-register rc=1 · 52 refusals every pass since 12-14 · none a registered row):
// the install pass (rail `register --update`) skips events-only subscribers · a never-registered invalid declaration is drift (exit 0)
// · a REGISTERED trigger whose declaration now fails still exits 1.
test('rail install pass: events-only skipped · unregistered invalid = drift (exit 0) · registered refusal = exit 1', async () => {
  const { mkdirSync, writeFileSync, readFileSync } = await import('node:fs');
  const root = join(dir, 'pkg');
  const stateRoot = join(dir, 'state');
  mkdirSync(join(root, 'graphs', 'triggers'), { recursive: true });
  mkdirSync(join(root, 'graphs', 'supervisors'), { recursive: true });
  mkdirSync(join(root, 'graphs', 'loop-agents', 'sim-owner'), { recursive: true });
  writeFileSync(join(root, 'graphs', 'loop-agents', 'sim-owner', 'agent.yaml'), 'id: sim-owner\n');
  const good = (cron: string) => ['graph_id: good', "supervisors: [{ ref: 'loop:sim-owner@1', role: primary, scope: run }]",
    'loop:', '  owner: OP', `  trigger: { cron: '${cron}' }`, "  goal: { kind: file-mtime, path: '/tmp/x.done' }", ''].join('\n');
  writeFileSync(join(root, 'graphs', 'triggers', 'good.yaml'), good('*/10 * * * *'));
  writeFileSync(join(root, 'graphs', 'supervisors', 'autopsy.yaml'), 'graph_id: autopsy-subscriber\nloop:\n  trigger:\n    events: [release.failed]\n');
  writeFileSync(join(root, 'graphs', 'supervisors', 'no-owner.yaml'), "graph_id: no-owner\nloop:\n  trigger: { cron: '*/5 * * * *' }\n");
  const run = async (): Promise<{ code: number; errs: string[] }> => {
    const errs: string[] = [];
    const origErr = console.error; const prior = process.exitCode;
    console.error = (...a: unknown[]) => { errs.push(a.join(' ')); };
    try {
      process.exitCode = 0;
      const p = new Command().exitOverride();
      registerTriggerCommands(p.command('loop'), { root, stateRoot, reconcileTabs: async () => {} });
      await p.parseAsync(['loop', 'trigger', 'register', '--update', '--json'], { from: 'user' });
      return { code: Number(process.exitCode ?? 0), errs };
    } finally { console.error = origErr; process.exitCode = prior ?? 0; }
  };
  const first = await run();
  expect(first.code).toBe(0);
  expect(first.errs.some(e => e.includes('autopsy'))).toBe(false);
  expect(first.errs.filter(e => e.startsWith('refused '))).toEqual([expect.stringContaining('graphs/supervisors/no-owner.yaml')]);
  writeFileSync(join(root, 'graphs', 'triggers', 'good.yaml'), "graph_id: good\nloop:\n  trigger: { cron: '*/10 * * * *' }\n");
  const second = await run();
  expect(second.code).toBe(1);
  expect(second.errs.some(e => e.startsWith('refused graphs/triggers/good.yaml'))).toBe(true);
  expect(readFileSync(join(stateRoot, 'loop-logs', 'elanous-loop-trigger-declaration-drift.log'), 'utf8')).toContain('no-owner');
  // ③ the pass leaves its counts · an unbroken M>0 keeps its first «rejectedSince»
  const summary = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8')) as { registered: number; rejected: number; rejectedRegistered: number; rejectedSince: string | null };
  expect([summary.rejected, summary.rejectedRegistered]).toEqual([2, 1]);
  const firstSince = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8')).rejectedSince;
  expect(firstSince).toBeString();
  const priorRun = process.env.OPS_RUN;
  process.env.OPS_RUN = 'rail-run-7';
  try {
    await run();
    const third = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8'));
    expect([third.state, third.rejectedSince, third.runId]).toEqual(['done', firstSince, 'rail-run-7']);
    // r1d: a pass that dies after its start marker leaves {state: running} for ITS run — rejectedSince carried, never the last counts
    const { rmSync } = await import('node:fs');
    rmSync(join(root, 'graphs'), { recursive: true, force: true });
    process.env.OPS_RUN = 'rail-run-8';
    await run();
    const died = JSON.parse(readFileSync(join(stateRoot, 'loops', 'trigger-register-last.json'), 'utf8'));
    expect([died.state, died.runId, died.rejectedSince, died.rejected]).toEqual(['running', 'rail-run-8', firstSince, undefined]);
    // r1e: a start marker that cannot be written stops the pass (exit 1 · nothing registered) — no earlier same-run `done` survives as this attempt's
    const { mkdirSync: mk } = await import('node:fs');
    // r1f: a same-run `done` summary already there · only the marker write fails (a directory at its tmp path) → exit 1 · no summary left
    const { writeFileSync: wf, existsSync: ex } = await import('node:fs');
    const sum = join(stateRoot, 'loops', 'trigger-register-last.json');
    wf(sum, JSON.stringify({ runId: 'rail-run-8', state: 'done', registered: 9, rejected: 0 }));
    mk(`${sum}.${process.pid}.tmp`);
    const blocked = await run();
    expect(blocked.code).toBe(1);
    expect(blocked.errs.some(e => e.includes('start marker write failed'))).toBe(true);
    expect(ex(sum)).toBe(false);
    // (the done-mark then names it unreadable — ops-work.test «done builtin attach» covers a missing run-scoped summary)
  } finally { if (priorRun === undefined) delete process.env.OPS_RUN; else process.env.OPS_RUN = priorRun; }
});
