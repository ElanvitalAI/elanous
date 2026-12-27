import { afterEach, expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerLoopCommands } from './loop-cli.js';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig } from '../user-config.js';
import { debug } from '../debug/log.js';
import { checkLoops } from './checker.js';
import { inventoryCrontab, listSchedules, openSchedulesDb } from '../domains/schedule-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import { listAllLoops, listLoops, loopCronCommand, loopCronLogPath, loopRecentRuns, loopStatus, registerGraphTriggerRun, runLoop, setLoopEnabled,
  type LoopRegistryOptions } from './registry.js';
import { LOOP_MESSAGE_ROUTES } from './msg-address.js';
import { MsgStore } from '../msg/msg-store.js';
import { oldFormText } from '../graph-v2/graph-document.js';

/** A shipped graph as text for a copy in a test's own root: a copy is not ours, so it is written in the old form. */
function shippedText(...parts: string[]): string {
  const file = join(import.meta.dir, '..', '..', 'graphs', ...parts);
  return oldFormText(readFileSync(file, 'utf8'), file);
}

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'loops-registry-'));
  dirs.push(root);
  const stateRoot = join(root, 'state');
  mkdirSync(join(root, 'graphs', 'daily'), { recursive: true });
  const body = (id: string, header = '') => `graph_id: ${id}\nversion: 1\n${header}entry_node: step\nterminal_nodes: [done]\nnodes:\n  - { node_id: step, kind: agent, recipe: 'cmd:step', max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: step, to: done }\n`;
  const cronFile = join(root, 'graphs', 'daily', 'cron.yaml');
  writeFileSync(cronFile, body('daily', "loop:\n  title: Daily\n  root: 조율자\n  trigger:\n    cron: '0 7 * * *'\n"));
  writeFileSync(join(root, 'graphs', 'event.yaml'), body('event', 'loop:\n  trigger:\n    events: [manual]\n'));
  writeFileSync(join(root, 'graphs', 'plain.yaml'), body('plain'));
  writeFileSync(join(root, 'graphs', 'daily', 'recipes.yaml'), 'step:\n  command: "printf ok"\n');
  const db = openSchedulesDb(join(root, 'schedules.db'));
  const line = '0 7 * * * cd ' + root + ' && bun bin/elanous.mjs graph run graphs/daily/cron.yaml';
  inventoryCrontab(db, { crontab: line + '\n' });
  const rows = listSchedules(db);
  db.close();
  const opts: LoopRegistryOptions = { root, stateRoot, now: new Date('2026-09-28T06:30:00.000Z'), schedules: rows };
  return { root, stateRoot, cronFile, line, opts };
}

test('graph trigger registration is idempotent per trigger and dedupe key in the dispatch SSOT', () => {
  const f = fixture();
  const identity = { triggerId: 'orders-webhook', dedupeKey: 'delivery-1', graphId: 'orders' };
  const log = spyOn(debug, 'log');
  let first: ReturnType<typeof registerGraphTriggerRun>;
  try {
    first = registerGraphTriggerRun(identity, { registryRoot: f.stateRoot, stateRoot: f.stateRoot,
      createRunId: () => 'orders-run-1' });
    expect(log).toHaveBeenCalledWith('loops.registry', 'graph-trigger-registered', {
      graphId: 'orders', runId: 'orders-run-1', created: true,
    });
  } finally { log.mockRestore(); }
  const retry = registerGraphTriggerRun(identity, { registryRoot: f.stateRoot, stateRoot: f.stateRoot,
    createRunId: () => 'unused-retry-run' });
  const retryWithBrokenRunIdFactory = registerGraphTriggerRun(identity, {
    registryRoot: f.stateRoot, stateRoot: f.stateRoot,
    createRunId: () => { throw new Error('run ID factory must not run for an existing binding'); },
  });
  const nextDelivery = registerGraphTriggerRun({ ...identity, dedupeKey: 'delivery-2' }, {
    registryRoot: f.stateRoot, stateRoot: f.stateRoot, createRunId: () => 'orders-run-1',
  });

  expect(first).toEqual({ ...identity, runId: 'orders-run-1', stateRoot: f.stateRoot, created: true });
  expect(retry).toEqual({ ...identity, runId: 'orders-run-1', stateRoot: f.stateRoot, created: false });
  expect(retryWithBrokenRunIdFactory).toEqual({ ...identity, runId: 'orders-run-1', stateRoot: f.stateRoot, created: false });
  expect(nextDelivery).toEqual({ ...identity, dedupeKey: 'delivery-2', runId: 'orders-run-1', stateRoot: f.stateRoot, created: true });
  expect(() => registerGraphTriggerRun({ ...identity, graphId: 'other-graph' }, {
    registryRoot: f.stateRoot, stateRoot: f.stateRoot,
  })).toThrow('graph trigger binding conflict');
  expect(() => registerGraphTriggerRun(identity, {
    registryRoot: f.stateRoot, stateRoot: join(f.stateRoot, 'other-state'),
  })).toThrow('graph trigger binding conflict');
});

test('loop registry uses the inbox address export and reads unread counts from its own state root', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'graphs', 'orchestrator.yaml'), "graph_id: orchestrator\nloop:\n  trigger:\n    events: [manual]\n");
  writeFileSync(join(f.root, 'graphs', 'guardian.yaml'), "graph_id: guardian\nloop:\n  trigger:\n    events: [manual]\n");
  const messageDir = join(f.stateRoot, 'msg');
  mkdirSync(messageDir, { recursive: true });
  const store = new MsgStore(join(messageDir, 'messages.db'));
  try {
    store.post({ from: 'UX', to: LOOP_MESSAGE_ROUTES.orchestrator.msgAddress, body: 'question' });
    store.post({ from: 'UX', to: LOOP_MESSAGE_ROUTES.guardian.msgAddress, body: 'question' });
  } finally { store.close(); }
  const entries = listLoops(f.opts);
  expect(entries.find(entry => entry.id === 'orchestrator')).toMatchObject({
    msgAddress: LOOP_MESSAGE_ROUTES.orchestrator.msgAddress, replyBody: 'rules', wake: 'cron', wakeSource: 'loop-table', unreadCount: 1,
  });
  expect(entries.find(entry => entry.id === 'guardian')).toMatchObject({
    msgAddress: 'GUARDIAN', replyBody: 'agent', wake: 'cron', unreadCount: 1,
  });
  expect(entries.find(entry => entry.id === 'daily')).toMatchObject({ msgAddress: null, replyBody: 'none', wake: 'none', unreadCount: null });
  expect(listAllLoops(f.opts).find(entry => entry.id === 'orchestrator')).toMatchObject({
    msgAddress: LOOP_MESSAGE_ROUTES.orchestrator.msgAddress, replyBody: 'rules', unreadCount: 1,
  });
});

test('cron shell chooses the newest redirect from outer and inner fence commands, or the newer DB record', () => {
  const f = fixture();
  const now = new Date('2026-10-05T07:30:00Z');
  const at = (name: string, time: string) => {
    const file = join(f.root, name);
    writeFileSync(file, name);
    utimesSync(file, new Date(time), new Date(time));
    return file;
  };
  at('A.json', '2026-10-05T07:29:00Z');
  at('A.err', '2026-10-05T07:24:00Z');
  at('F.log', '2026-10-05T07:20:00Z');
  const lone = at('only.err', '2026-10-05T07:28:00Z');
  const older = at('older.log', '2026-10-05T07:10:00Z');
  const lines = [
    `*/5 * * * * cd ${f.root} && hq-fence cron 'eln loop status --json > A.json 2>> A.err' >> F.log`,
    `*/5 * * * * eln loop status --json 2>>'${lone}'`,
    '*/5 * * * * eln loop status --json > /dev/null 2>&1',
    `*/5 * * * * eln loop status --json 1>> "${older}"`,
    '*/5 * * * * eln loop list --all',
  ];
  const db = openSchedulesDb(join(f.root, 'redirects.db'));
  const observations: Array<{ id: string; targets: number; picked: string }> = [];
  const original = debug.log;
  try {
    inventoryCrontab(db, { crontab: lines.join('\n') + '\n' });
    const rows = listSchedules(db);
    db.run('UPDATE schedule_registry SET last_run = ? WHERE id = ?',
      ['2026-10-05T07:15:00Z', rows.find(row => row.command?.includes('/dev/null'))!.id]);
    db.run('UPDATE schedule_registry SET last_run = ? WHERE id = ?',
      ['2026-10-05T07:25:00Z', rows.find(row => row.command?.includes('older.log'))!.id]);
    debug.log = ((category, event, data) => {
      if (category === 'loops.registry' && event === 'cron-last-run') observations.push(data as typeof observations[number]);
    }) as typeof debug.log;
    const all = listAllLoops({ ...f.opts, now, schedules: listSchedules(db) }).filter(loop => loop.kind === 'cron-shell');
    const get = (needle: string) => all.find(loop => loop.command?.includes(needle))!;
    const inner = get('A.json');
    const only = get('only.err');
    const nullOnly = get('/dev/null');
    const dbNewer = get('older.log');
    const none = get('loop list');
    expect(inner).toMatchObject({ lastRunAt: '2026-10-05T07:29:00.000Z', evidence: 'log-mtime' });
    expect(only).toMatchObject({ lastRunAt: '2026-10-05T07:28:00.000Z', evidence: 'log-mtime' });
    expect(nullOnly).toMatchObject({ lastRunAt: '2026-10-05T07:15:00Z', evidence: 'registry' });
    expect(dbNewer).toMatchObject({ lastRunAt: '2026-10-05T07:25:00Z', evidence: 'registry' });
    expect(none.lastRunAt).toBeUndefined();
    expect(none.evidence).toBeUndefined();
    expect(observations).toHaveLength(5);
    expect(observations).toEqual(expect.arrayContaining([
      { id: inner.id, targets: 3, picked: 'log-mtime' },
      { id: only.id, targets: 1, picked: 'log-mtime' },
      { id: nullOnly.id, targets: 0, picked: 'registry' },
      { id: dbNewer.id, targets: 1, picked: 'registry' },
      { id: none.id, targets: 0, picked: 'none' },
    ]));
    expect(checkLoops([inner], now)[0]?.state).toBe('alive');
  } finally { debug.log = original; db.close(); }
});

test('operational hq-fence loop checker run within five minutes is not late', () => {
  const f = fixture();
  const now = new Date('2026-10-05T07:30:00Z');
  const output = join(f.root, 'loop-check.json');
  const error = join(f.root, 'loop-check.err');
  writeFileSync(output, '{}');
  writeFileSync(error, '');
  utimesSync(output, new Date('2026-10-05T07:28:00Z'), new Date('2026-10-05T07:28:00Z'));
  utimesSync(error, new Date('2026-10-05T07:18:00Z'), new Date('2026-10-05T07:18:00Z'));
  const db = openSchedulesDb(join(f.root, 'operational.db'));
  try {
    inventoryCrontab(db, { crontab: `*/5 * * * * /home/ops/.elanous/bin/hq-fence cron '/home/ops/.bun/bin/eln loop status --all --notify --json > ${output} 2>> ${error}' # LOOP-CHECK1 5분 점검기\n` });
    const row = listSchedules(db)[0]!;
    db.run('UPDATE schedule_registry SET last_run = ? WHERE id = ?', ['2026-10-04T03:12:00Z', row.id]);
    const configPath = join(f.root, 'config.json');
    writeFileSync(configPath, JSON.stringify({ loops: { owners: { 'elanous:loop-status': 'MK' } } }));
    const entry = listAllLoops({ ...f.opts, now, schedules: listSchedules(db), config: buildUserConfig(configPath) })
      .find(loop => loop.id === 'elanous:loop-status')!;
    expect(entry).toMatchObject({ id: 'elanous:loop-status', owner: 'MK', lastRunAt: '2026-10-05T07:28:00.000Z', evidence: 'log-mtime' });
    expect(checkLoops([entry], now)[0]?.state).toBe('alive');
  } finally { db.close(); }
});

test('redirect variants and home expansion use the newest existing file, never /dev/null', () => {
  const f = fixture();
  const now = new Date('2026-10-05T07:30:00Z');
  const file = join(f.root, 'space name.log');
  const newer = join(f.root, 'newer.log');
  writeFileSync(file, 'file');
  writeFileSync(newer, 'newer');
  for (const [path, time] of [[file, '07:20'], [newer, '07:29']] as const) {
    utimesSync(path, new Date(`2026-10-05T${time}:00Z`), new Date(`2026-10-05T${time}:00Z`));
  }
  const db = openSchedulesDb(join(f.root, 'variants.db'));
  const homeName = `.loop-check-registry-${process.pid}-${Date.now()}.log`;
  const home = join(f.root, 'home');
  mkdirSync(home, { recursive: true });
  const actualHomeFile = join(home, homeName);
  writeFileSync(actualHomeFile, 'home');
  utimesSync(actualHomeFile, new Date('2026-10-05T07:10:00Z'), new Date('2026-10-05T07:10:00Z'));
  try {
    inventoryCrontab(db, { crontab: `*/5 * * * * cd '${f.root}' && sh -c 'echo ok' > /dev/null 1> "space name.log" 1>> ~/${homeName} 2> missing.err 2>> $HOME/${homeName} &> /dev/null &>> '${newer}'\n` });
    const entry = listAllLoops({ ...f.opts, now, home, schedules: listSchedules(db) })
      .find(loop => loop.kind === 'cron-shell')!;
    expect(entry).toMatchObject({ lastRunAt: '2026-10-05T07:29:00.000Z', evidence: 'log-mtime' });
    const redirects = ['>', '>>', '1>', '1>>', '2>', '2>>', '&>', '&>>'];
    inventoryCrontab(db, { crontab: redirects.map((redirect, i) =>
      `*/5 * * * * zsh scripts/variant-${i}.sh ${redirect}'${newer}'`).join('\n') + '\n' });
    const variants = listAllLoops({ ...f.opts, now, schedules: listSchedules(db) }).filter(loop => loop.kind === 'cron-shell');
    expect(variants).toHaveLength(redirects.length);
    for (let i = 0; i < redirects.length; i++) {
      expect(variants.find(loop => loop.command?.includes(`variant-${i}.sh`))).toMatchObject({
        lastRunAt: '2026-10-05T07:29:00.000Z', evidence: 'log-mtime',
      });
    }
  } finally { db.close(); }
});

test('loop status keeps its five-run default while health can read older run history', () => {
  const f = fixture();
  const dir = join(f.stateRoot, 'graph-runs', 'daily');
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 6; i++) {
    const file = join(dir, `run-${i}.json`);
    const at = new Date(Date.UTC(2026, 9, 8, i)).toISOString();
    writeFileSync(file, JSON.stringify({ graphId: 'daily', runId: `run-${i}`, startedAt: at,
      status: 'failed', nodes: [{ nodeId: 'step', ok: false }], path: ['step'] }));
    utimesSync(file, new Date(at), new Date(at));
  }
  expect(loopStatus('daily', f.opts).recentRuns.map(run => run.runId)).toEqual(['run-5', 'run-4', 'run-3', 'run-2', 'run-1']);
  expect(loopRecentRuns('daily', f.opts, 50).map(run => run.runId))
    .toEqual(['run-5', 'run-4', 'run-3', 'run-2', 'run-1', 'run-0']);
  expect(loopRecentRuns('daily', f.opts, 2).map(run => run.runId)).toEqual(['run-5', 'run-4']);
});

test('list joins graph and cron by path, excludes untriggered graph, exposes next and last run', () => {
  const f = fixture();
  mkdirSync(join(f.stateRoot, 'graph-runs', 'daily'), { recursive: true });
  const path = join(f.stateRoot, 'graph-runs', 'daily', 'run-1.json');
  writeFileSync(path, JSON.stringify({ graphId: 'daily', runId: 'run-1', startedAt: '2026-09-27T00:00:00Z', finishedAt: '2026-09-27T00:00:05Z', status: 'failed', nodes: [{ nodeId: 'step', ok: false }], path: ['step'] }));
  const list = listLoops(f.opts);
  expect(list.map(l => l.id)).toEqual(['daily', 'event']);
  expect(list[0]).toMatchObject({ title: 'Daily', enabled: true, nextRun: expect.any(String),
    trigger: { cron: '0 7 * * *' }, lastRun: { status: 'failed', at: '2026-09-27T00:00:00Z', path, durationMs: 5000 } });
  expect(list[1]).toMatchObject({ enabled: false, nextRun: null, trigger: { events: ['manual'] } });
  expect(loopStatus('daily', f.opts).recentRuns[0]?.failedNodes).toEqual(['step']);
  expect(() => loopStatus('plain', f.opts)).toThrow('loop not found');
});

test('a wrapper cron counts as the loop only when it declares the graph id in a trailing marker', () => {
  const f = fixture();
  const db = openSchedulesDb(join(f.root, 'wrap.db'));
  inventoryCrontab(db, { crontab: [
    '0 7 * * * zsh $HOME/wrap/daily-cron.sh  # elanous-loop=daily',
    '0 8 * * * zsh $HOME/wrap/other.sh  # elanous-loop=daily-2',
    '0 9 * * * zsh $HOME/wrap/mentions.sh graphs/daily/cron.yaml',
  ].join('\n') + '\n' });
  const rows = listSchedules(db);
  db.close();
  const daily = listLoops({ ...f.opts, schedules: rows }).find(l => l.id === 'daily');
  expect(daily).toMatchObject({ enabled: true, nextRun: expect.any(String) });
  expect(daily?.jobs.map(j => j.cron)).toEqual(['0 7 * * *']);
});

test('intake cron entry script is counted once and start toggles that job instead of creating a second line', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'graphs', 'intake'));
  writeFileSync(join(f.root, 'graphs', 'intake', 'intake-daily.yaml'),
    shippedText('intake', 'intake-daily.yaml'));
  const line = '0 7 * * * zsh $HOME/.claude/skills/yt-vault/scripts/intake-cron.sh';
  const db = openSchedulesDb(join(f.root, 'intake.db'));
  const refresh = (cron: string) => {
    inventoryCrontab(db, { crontab: cron + '\n' });
    opts.schedules = listSchedules(db);
  };
  const actions: string[] = [];
  const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async (action, args) => {
    actions.push(action);
    expect(args.id).toBe(opts.schedules?.find(row => row.command?.includes('intake-cron.sh'))?.id);
    refresh(action === 'disable' ? `# ${line}` : line);
    return { changed: true };
  } };
  try {
    refresh(line);
    const intake = listLoops(opts).find(l => l.id === 'intake-daily');
    expect(intake).toMatchObject({ enabled: true, jobs: [{ enabled: true, entryScript: true, cron: '0 7 * * *' }] });
    expect(intake?.jobs).toHaveLength(1);
    const jobId = intake!.jobs[0]!.id;
    expect(listLoops(opts).find(l => l.id === 'daily')?.jobs).toHaveLength(0);
    expect(await setLoopEnabled('intake-daily', true, false, opts)).toMatchObject({ changed: false, entryScript: true });
    expect(await setLoopEnabled('intake-daily', false, false, opts)).toMatchObject({ dryRun: true, entryScript: true,
      changes: [{ action: 'disable', id: jobId }] });
    expect(await setLoopEnabled('intake-daily', false, true, opts)).toMatchObject({ changed: true, entryScript: true });
    expect(listLoops(opts).find(l => l.id === 'intake-daily')).toMatchObject({ enabled: false, jobs: [{ enabled: false, entryScript: true }] });
    const preview = await setLoopEnabled('intake-daily', true, false, opts) as { changes: Array<{ action: string; id: string }> };
    expect(preview.changes).toEqual([{ action: 'enable', id: jobId }]);
    expect(preview.changes.filter(change => change.action === 'create')).toHaveLength(0);
    expect(await setLoopEnabled('intake-daily', true, true, opts)).toMatchObject({ changed: true, entryScript: true });
    expect(actions).toEqual(['disable', 'enable']);
    expect(listLoops(opts).find(l => l.id === 'intake-daily')?.jobs).toHaveLength(1);
    refresh(`${line} && bun bin/elanous.mjs graph run graphs/intake/intake-daily.yaml`);
    expect(listLoops(opts).find(l => l.id === 'intake-daily')?.jobs).toHaveLength(1);
  } finally { db.close(); }
});

test('cron_entry only matches the executed script, not a similarly named script or a mention', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'graphs', 'intake'));
  writeFileSync(join(f.root, 'graphs', 'intake', 'intake-daily.yaml'),
    shippedText('intake', 'intake-daily.yaml')
      .replace('loop:\n', 'loop:\n  root: 수호자\n'));
  const db = openSchedulesDb(join(f.root, 'entry-decoys.db'));
  try {
    inventoryCrontab(db, { crontab: [
      '0 7 * * * zsh $HOME/scripts/intake-cron.sh.bak',
      '0 8 * * * echo intake-cron.sh',
      '0 9 * * * zsh $HOME/scripts/other.sh intake-cron.sh',
      '0 10 * * * zsh $HOME/scripts/other.sh # intake-cron.sh',
    ].join('\n') + '\n' });
    const opts = { ...f.opts, schedules: listSchedules(db) };
    const intake = listLoops(opts).find(l => l.id === 'intake-daily');
    expect(intake).toMatchObject({ enabled: false, jobs: [] });
    expect(await setLoopEnabled('intake-daily', true, false, opts)).toMatchObject({
      dryRun: true, changes: [{ action: 'create' }],
    });
    expect(listLoops(opts).find(l => l.id === 'daily')?.jobs).toHaveLength(0);
  } finally { db.close(); }
});

test('retro-daily graph declares 조율자 root and OP owner so a new cron can be registered', async () => {
  const f = fixture();
  mkdirSync(join(f.root, 'graphs', 'retro'));
  writeFileSync(join(f.root, 'graphs', 'retro', 'daily.yaml'),
    shippedText('retro', 'daily.yaml'));
  const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async () => { throw new Error('dry run must not register'); } };
  expect(loopStatus('retro-daily', opts)).toMatchObject({ root: '조율자', owner: 'OP', ownerSource: 'header', enabled: false, jobs: [] });
  expect(await setLoopEnabled('retro-daily', true, false, opts)).toMatchObject({
    dryRun: true, changes: [{ action: 'create', cron: '40 22 * * *' }],
  });
});

test('legacy loop without root stays readable without CLI stderr but cannot create a new cron', async () => {
  const f = fixture();
  const warnings: string[] = [];
  const warn = spyOn(console, 'warn').mockImplementation(message => { warnings.push(String(message)); });
  let called = 0;
  try {
    const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async () => { called++; } };
    const entry = listLoops(opts).find(loop => loop.id === 'daily');
    expect(entry).toMatchObject({ id: 'daily', enabled: false, root: '조율자' });
    const legacy = listLoops(opts).find(loop => loop.id === 'event');
    expect(legacy).toMatchObject({ id: 'event', enabled: false });
    expect(legacy?.root).toBeUndefined();
    expect(warnings).toEqual([]);
    writeFileSync(join(f.root, 'graphs', 'null-root.yaml'), "graph_id: null-root\nloop:\n  root: null\n  trigger:\n    events: [manual]\n");
    expect(listLoops(opts).find(loop => loop.id === 'null-root')?.root).toBeUndefined();
    expect(warnings).toEqual([]);
    writeFileSync(join(f.root, 'graphs', 'legacy-cron.yaml'), "graph_id: legacy-cron\nloop:\n  trigger:\n    cron: '0 8 * * *'\n");
    expect(listLoops(opts).find(loop => loop.id === 'legacy-cron')).toBeDefined();
    await expect(setLoopEnabled('legacy-cron', true, false, opts)).rejects.toThrow('requires root');
    await expect(setLoopEnabled('legacy-cron', true, true, opts)).rejects.toThrow('requires root');
    expect(called).toBe(0);
  } finally { warn.mockRestore(); }
});

test('legacy rootless loop with an existing cron can still stop and restart', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'graphs', 'legacy-cron.yaml'),
    "graph_id: legacy-cron\nloop:\n  trigger:\n    cron: '0 8 * * *'\n");
  const db = openSchedulesDb(join(f.root, 'legacy-existing.db'));
  const line = `0 8 * * * cd ${f.root} && bun bin/elanous.mjs graph run graphs/legacy-cron.yaml`;
  const actions: string[] = [];
  const opts: LoopRegistryOptions = { ...f.opts, scheduleAction: async action => {
    actions.push(action); return { changed: true };
  } };
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    inventoryCrontab(db, { crontab: `${line}\n` });
    opts.schedules = listSchedules(db);
    expect(await setLoopEnabled('legacy-cron', false, true, opts)).toMatchObject({ changed: true });
    inventoryCrontab(db, { crontab: `# ${line}\n` });
    opts.schedules = listSchedules(db);
    expect(await setLoopEnabled('legacy-cron', true, true, opts)).toMatchObject({ changed: true });
    expect(actions).toEqual(['disable', 'enable']);
  } finally { warn.mockRestore(); db.close(); }
});

test('registry projects metadata from YAML through list, all, and status; new root-backed loop registers', async () => {
  const f = fixture();
  writeFileSync(join(f.root, 'graphs', 'child.yaml'), "graph_id: child\nloop:\n  title: Child\n  root: 수호자\n  parent: daily\n  owner: RES\n  purpose: 검증\n  stage: shadow\n  trigger:\n    cron: '0 8 * * *'\n");
  const actions: string[] = [];
  const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async action => { actions.push(action); return { changed: true }; } };
  const metadata = { root: '수호자', parent: 'daily', owner: 'RES', ownerSource: 'header', purpose: '검증', stage: 'shadow' };
  expect(listLoops(opts).find(loop => loop.id === 'child')).toMatchObject(metadata);
  expect(loopStatus('child', opts)).toMatchObject(metadata);
  expect(listAllLoops(opts).find(loop => loop.id === 'child')).toMatchObject(metadata);
  expect(await setLoopEnabled('child', true, false, opts)).toMatchObject({ dryRun: true, changes: [{ action: 'create' }] });
  expect(await setLoopEnabled('child', true, true, opts)).toMatchObject({ changed: true });
  expect(actions).toEqual(['create']);
});

test('registry still projects TC from a graph header after accepting RES', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'graphs', 'tc-child.yaml'), "graph_id: tc-child\nloop:\n  title: TC Child\n  root: 수호자\n  owner: TC\n  trigger:\n    events: [manual]\n");
  const metadata = { owner: 'TC', ownerSource: 'header' };
  expect(listLoops(f.opts).find(loop => loop.id === 'tc-child')).toMatchObject(metadata);
  expect(loopStatus('tc-child', f.opts)).toMatchObject(metadata);
  expect(listAllLoops(f.opts).find(loop => loop.id === 'tc-child')).toMatchObject(metadata);
});

test('registry isolates invalid root and stage while retaining valid loop entries', () => {
  const f = fixture();
  writeFileSync(join(f.root, 'graphs', 'bad.yaml'), "graph_id: bad\nloop:\n  root: 기타\n  trigger:\n    events: [manual]\n");
  expect(listLoops(f.opts).map(loop => loop.id)).toEqual(['daily', 'event']);
  writeFileSync(join(f.root, 'graphs', 'bad.yaml'), "graph_id: bad\nloop:\n  root: 조율자\n  stage: obsolete\n  trigger:\n    events: [manual]\n");
  expect(listLoops(f.opts).map(loop => loop.id)).toEqual(['daily', 'event']);
  expect(JSON.stringify(listAllLoops(f.opts))).not.toBe('[]');
});

test('a duplicate loop graph_id isolates only the clashing graphs and keeps the rest listing (LOOP-DUP-GRAPHID)', () => {
  const f = fixture();
  // 12-07: graphs/ops/codex-mirror.yaml ⊕ graphs/triggers/codex-mirror.yaml shared graph_id codex-mirror → the whole
  // registry threw and `eln loop list` · `loop status DSP|BRD|COS` went red. Three copies to show every twin is dropped.
  for (const dir of ['ops', 'triggers', 'zz']) {
    mkdirSync(join(f.root, 'graphs', dir), { recursive: true });
    writeFileSync(join(f.root, 'graphs', dir, 'twin.yaml'), "graph_id: twin\nloop:\n  root: 수호자\n  trigger:\n    cron: '*/30 * * * *'\n");
  }
  const logged: unknown[] = [];
  const log = spyOn(debug, 'log').mockImplementation((_cat: string, event: string, data?: unknown) => { if (event === 'graph-duplicate-id') logged.push(data); });
  const written: string[] = [];
  const stderr = spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { written.push(String(chunk)); return true; });
  try {
    expect(listLoops(f.opts).map(loop => loop.id)).toEqual(['daily', 'event']);
    expect(written.filter(line => line.includes('duplicate loop graph_id twin'))).toHaveLength(1);
    expect(listLoops(f.opts).map(loop => loop.id)).toEqual(['daily', 'event']);
    expect(written.filter(line => line.includes('duplicate loop graph_id twin'))).toHaveLength(1);
    expect(loopStatus('daily', f.opts)).toMatchObject({ id: 'daily' });
    expect(() => loopStatus('twin', f.opts)).toThrow('loop isolated: duplicate graph_id twin (graphs/ops/twin.yaml · graphs/triggers/twin.yaml · graphs/zz/twin.yaml)');
    expect(() => listAllLoops(f.opts)).not.toThrow();
  } finally { log.mockRestore(); stderr.mockRestore(); }
  expect(logged[0]).toEqual({ id: 'twin', files: ['graphs/ops/twin.yaml', 'graphs/triggers/twin.yaml', 'graphs/zz/twin.yaml'] });
  // a copy the registry drops anyway (off-list root) never isolates a valid one, whatever the file order
  writeFileSync(join(f.root, 'graphs', 'aa-solo.yaml'), "graph_id: solo\nloop:\n  root: 수호자\n  trigger:\n    events: [manual]\n");
  writeFileSync(join(f.root, 'graphs', 'zz', 'solo.yaml'), "graph_id: solo\nloop:\n  root: 기타\n  trigger:\n    events: [manual]\n");
  const quiet = spyOn(process.stderr, 'write').mockImplementation(() => true);
  try { expect(listLoops(f.opts).map(loop => loop.id)).toEqual(['solo', 'daily', 'event']); } finally { quiet.mockRestore(); }
});

test('new graph cron uses the state root and rejects cron metacharacters', () => {
  const f = fixture();
  expect(loopCronLogPath('daily', f.stateRoot)).toBe(join(f.stateRoot, 'loop-logs', 'elanous-loop-daily.log'));
  expect(loopCronCommand('daily', 'graphs/daily/cron.yaml', f.root, '/usr/bin/bun', f.stateRoot)).toBe(
    `cd ${f.root} && /usr/bin/bun bin/elanous.mjs loop cron daily --graph graphs/daily/cron.yaml --state-root ${f.stateRoot} # elanous-loop=daily`);
  for (const bad of ['relative', '/tmp/bad%path', '/tmp/bad\npath']) {
    expect(() => loopCronLogPath('daily', bad)).toThrow();
  }
});

test('cron command quotes shell-hostile paths and keeps the crontab line shape', () => {
  const f = fixture();
  const state = join(f.root, "state it's $safe");
  const root = join(f.root, "project it's $safe");
  const bin = join(f.root, "fake bun's");
  const command = loopCronCommand('daily', "graphs/it's a.yaml", root, bin, state);
  expect(command).toBe(`cd '${root.replace(/'/g, "'\\''")}' && '${bin.replace(/'/g, "'\\''")}' bin/elanous.mjs loop cron daily --graph 'graphs/it'\\''s a.yaml' --state-root '${state.replace(/'/g, "'\\''")}' # elanous-loop=daily`);
  // Cron splits on % and newline before the shell runs: reject them up front in any slot.
  expect(() => loopCronCommand('daily', 'graphs/has % percent.yaml', root, bin, state)).toThrow('invalid cron command path');
  expect(() => loopCronCommand('daily', 'graphs/x.yaml', 'root\nwith newline', bin, state)).toThrow('invalid cron command path');
  expect(() => loopCronCommand('daily', 'graphs/x.yaml', root, 'bun\nwith newline', state)).toThrow('invalid cron command path');
});

test('registration preview is side effect free and mkdir failure prevents dispatch', async () => {
  const f = fixture();
  let calls = 0;
  const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async () => { calls++; return {}; } };
  await setLoopEnabled('daily', true, false, opts);
  expect(calls).toBe(0);
  expect(() => readFileSync(join(f.stateRoot, 'loop-logs'))).toThrow();
  mkdirSync(f.stateRoot, { recursive: true });
  writeFileSync(join(f.stateRoot, 'loop-logs'), 'not a directory');
  await expect(setLoopEnabled('daily', true, true, opts)).rejects.toThrow();
  expect(calls).toBe(0);
});

test('start plans absent cron, --yes registers; stop disables and start restores without deletion', async () => {
  const f = fixture();
  let line = '';
  const db = openSchedulesDb(join(f.root, 'fake.db'));
  const opts: LoopRegistryOptions = { ...f.opts, schedules: [], scheduleAction: async (action, args) => {
    if (action === 'create') line = `${args.cron} ${args.command}`;
    else if (action === 'disable') line = `# ${line}`;
    else line = line.replace(/^# /, '');
    inventoryCrontab(db, { crontab: line + '\n' });
    opts.schedules = listSchedules(db);
    return { changed: true };
  } };
  try {
    expect(await setLoopEnabled('daily', true, false, opts)).toMatchObject({ dryRun: true, changes: [{ action: 'create', cron: '0 7 * * *' }] });
    expect(line).toBe('');
    expect(await setLoopEnabled('daily', true, true, opts)).toMatchObject({ changed: true });
    // cron runs in $HOME with a thin PATH — the line enters the package and names bun by absolute path,
    // and routes the log through the loop cron wrapper instead of a shell `>>` open (JUD #117698).
    expect(line).toContain(`cd ${f.opts.root} && ${process.execPath} bin/elanous.mjs loop cron daily --graph `);
    expect(line).toContain(`--state-root ${f.stateRoot} # elanous-loop=daily`);
    expect(listLoops(opts).find(l => l.id === 'daily')?.enabled).toBe(true);
    expect(await setLoopEnabled('daily', false, false, opts)).toMatchObject({ dryRun: true, changes: [{ action: 'disable' }] });
    expect(await setLoopEnabled('daily', false, true, opts)).toMatchObject({ changed: true });
    expect(line.startsWith('# ')).toBe(true);
    expect(listLoops(opts).find(l => l.id === 'daily')?.enabled).toBe(false);
    expect(await setLoopEnabled('daily', true, false, opts)).toMatchObject({ dryRun: true, changes: [{ action: 'enable' }] });
    expect(line.startsWith('# ')).toBe(true);
    expect(await setLoopEnabled('daily', true, true, opts)).toMatchObject({ changed: true });
    expect(line.startsWith('# ')).toBe(false);
    expect(listLoops(opts).find(l => l.id === 'daily')?.enabled).toBe(true);
    await expect(setLoopEnabled('event', true, false, opts)).rejects.toThrow('no cron job');
  } finally { db.close(); }
});

test('loop run delegates to graph runner and records duration for dry-run', async () => {
  const f = fixture();
  const state = await runLoop('daily', true, f.opts);
  expect(state).toMatchObject({ graphId: 'daily', status: 'done', dryRun: true, executed: 0 });
  const stored = JSON.parse(readFileSync(state.statePath, 'utf8'));
  expect(stored.startedAt).toEqual(expect.any(String));
  expect(stored.finishedAt).toEqual(expect.any(String));
  expect(loopStatus('daily', f.opts).recentRuns[0]?.durationMs).toBeGreaterThanOrEqual(0);
});

test('loop CLI exposes the five lifecycle actions with safe mutation flags', () => {
  const program = new Command();
  registerLoopCommands(program);
  const loop = program.commands.find(c => c.name() === 'loop');
  // contains, not equals: later loop verbs (homeostasis · dump · probe · templates) must not turn this lifecycle check red
  expect(loop?.commands.map(c => c.name())).toEqual(expect.arrayContaining(['body', 'agent', 'list', 'activity', 'status', 'start', 'stop', 'cron', 'run', 'package', 'trigger', 'index', 'owners', 'view', 'butler', 'demote', 'promote', 'guardian']));
  expect(loop?.commands.find(c => c.name() === 'start')?.options.map(o => o.long)).toContain('--yes');
  expect(loop?.commands.find(c => c.name() === 'stop')?.options.map(o => o.long)).toContain('--yes');
  expect(loop?.commands.find(c => c.name() === 'run')?.options.map(o => o.long)).toContain('--dry-run');
});

test('graph parser retains loop header and rejects invalid trigger', () => {
  const f = fixture();
  const source = readFileSync(f.cronFile, 'utf8');
  expect(parseGraphTemplateYaml(source).template?.loop?.trigger?.cron).toBe('0 7 * * *');
  expect(parseGraphTemplateYaml(source.replace("cron: '0 7 * * *'", 'cron: 7')).errors.some(e => e.path.endsWith('/loop/trigger/cron'))).toBe(true);
});
