import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readGraphRun } from '../graph-runner/runner.js';
import { liveLauncher, triggerTickCommand } from './trigger-cli.js';
import { launchdPathIssue, triggerPathIssues } from './trigger-install-check.js';
import { listLaunches, runLaunchChild } from './trigger-launch.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, triggerDeclSha, triggerRegistryPolicyPath } from './trigger-registry.js';

test('install swap and legacy registry migration select the new graph on the next trigger run', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'trigger-follow-current-')));
  const stateRoot = join(base, 'state');
  const file = 'graphs/triggers/follow-current.yaml';
  const current = join(base, 'current');
  const version = (id: string) => join(base, 'versions', id);
  const packageRoot = (id: string) => join(version(id), 'node_modules', 'elanous');
  const old = packageRoot('old');
  const next = packageRoot('new');
  const terminalVisits = 1; // Source: src/graph-runner/graph-events.test.ts uses a single-visit terminal fixture.
  const graph = (terminal: string) => `
graph_id: follow-current
version: 1
entry_node: ${terminal}
terminal_nodes: [${terminal}]
nodes:
  - { node_id: ${terminal}, kind: gate, recipe: none, max_visits: ${terminalVisits} }
edges: []
loop:
  owner: TC
  trigger: { cron: '* * * * *', time_zone: UTC }
  goal: { kind: file-mtime, path: '{stateRoot}/done' }
`;
  let db: ReturnType<typeof openTriggerRegistry> | undefined;
  try {
    for (const [root, terminal] of [[old, 'failed'], [next, 'done']] as const) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), graph(terminal));
      writeFileSync(join(dirname(join(root, file)), 'recipes.yaml'), '{}\n');
      mkdirSync(dirname(triggerRegistryPolicyPath(root)), { recursive: true });
      copyFileSync(triggerRegistryPolicyPath(), triggerRegistryPolicyPath(root));
    }
    symlinkSync(version('old'), current);
    expect(readTriggerDecl(join(old, file), old).file).toBe(file);
    expect(triggerTickCommand(old, stateRoot)).toContain(join(current, 'node_modules', 'elanous'));
    db = openTriggerRegistry(stateRoot, old);
    const declaration = readTriggerDecl(file, old);
    registerTrigger(db, declaration, { now: new Date('2026-12-06T01:00:00Z'), packageRoot: old });
    // Persist a pre-fix row, bypassing the new registration normalization.
    const legacy = { ...declaration, file: join(old, file) };
    db.query('UPDATE graph_trigger_registry SET decl_json = ?, decl_sha = ?').run(JSON.stringify(legacy), triggerDeclSha(legacy));
    db.close();
    db = undefined;

    const beforeSwap = liveLauncher(old, stateRoot);
    symlinkSync(version('new'), current + '.next');
    renameSync(current + '.next', current);
    expect(beforeSwap.root).toBe(old);
    rmSync(version('old'), { recursive: true });

    db = openTriggerRegistry(stateRoot, old);
    expect(listTriggers(db)[0]).toMatchObject({ file, declSha: triggerDeclSha(declaration), stage: 'live' });
    db.close();
    db = openTriggerRegistry(stateRoot, old);
    expect(db.query('SELECT old_path, new_path FROM graph_trigger_path_migrations').all()).toEqual([
      { old_path: join(old, file), new_path: file },
    ]);
    const registry = db;
    const launcher = liveLauncher(old, stateRoot);
    expect(launcher.root).toBe(next);
    expect(triggerPathIssues(next, listTriggers(db))).toEqual([]);
    const now = new Date('2026-12-06T01:01:00Z');
    const events = await tickTriggers(db, {
      now: () => now, vars: { seatState: base, stateRoot },
      runGraph: async () => { throw new Error('Expected a detached launch'); },
      postCard: async () => 'card', scheduleAction: async () => {},
      launcher: { ...launcher, start: async launch => {
        expect(await runLaunchChild(registry, launch.runId, stateRoot)).toEqual({ status: 'done' });
        return { pid: process.pid, pidStartedAt: now.toISOString() };
      } },
    });
    const [launch] = listLaunches(db);
    expect(launch?.graphPath).toBe(join(next, file));
    expect({ status: launch?.status, error: launch?.error, events: events.map(event => event.event) }).toEqual({
      status: 'done', error: null, events: ['launched', 'fired', 'launch-cap'],
    });
    expect(readGraphRun('follow-current', launch!.runId, stateRoot).path).toContain('done');
  } finally {
    db?.close();
    rmSync(base, { recursive: true, force: true });
  }
});

test('launchd detects pinned ProgramArguments even if they belong to the installed build', () => {
  const prefix = '/test/install';
  const Label = 'com.elanous.land-train-serve';
  const required = ['land-train-serve'];
  const pinned = join(prefix, 'versions', 'new', 'serve');
  expect(launchdPathIssue(prefix, { Label, ProgramArguments: ['bun', pinned] }, required))
    .toMatchObject({ id: Label, path: pinned, reason: 'Program path is pinned to a version directory' });
  expect(launchdPathIssue(prefix, { Label, ProgramArguments: ['bun', '/checkout/serve'] }, required))
    .toMatchObject({ id: Label, reason: 'ProgramArguments must use the current install' });
  expect(launchdPathIssue(prefix, { Label, ProgramArguments: ['bun', join(prefix, 'current', 'serve')] }, required))
    .toBeUndefined();
});
