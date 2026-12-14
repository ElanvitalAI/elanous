// NEXUS-TRIGGERS-ONE-VIEW — one Nexus Triggers list over every source
// (graph trigger registry · eln schedule · chat schedule · watch promise).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { seedNexusTriggerSources } from '../../ux-sim/sim-world/nexus/nexus-triggers-one-view.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import * as triggers from './triggers.js';

const roots: string[] = [];
const priorStateDir = process.env.ELANOUS_STATE_DIR;
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = priorStateDir;
});

/** Test universe: its own state root (never the operating home). */
function universe(): string {
  const root = mkdtempSync(join(process.cwd(), '.nexus-triggers-'));
  roots.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  return root;
}

const NOW = new Date('2026-12-07T12:00:00Z');

const seedFourSources = (root: string) => seedNexusTriggerSources(root, NOW);

test('one Nexus Triggers list merges graph · schedule · chat schedule · watch (user first, system folded)', () => {
  const root = universe();
  seedFourSources(root);
  const collect = (triggers as Record<string, unknown>).collectNexusTriggers as ((r: string, o: { now: Date }) => triggers.NexusTrigger[]) | undefined;
  expect(typeof collect).toBe('function');
  const all = collect!(root, { now: NOW });
  const keys = all.map(t => `${t.source}:${t.id}:${t.owner}`).sort();
  expect(keys.slice(0, 3)).toEqual(['chat-schedule:s-chat:user', 'graph:sys-loop:system', 'schedule:s-user:user']);
  expect(keys[3]).toMatch(/^watch:.+:user$/);
  expect(keys.length).toBe(4); // the row ported to a graph trigger is not copied
  const graph = all.find(t => t.source === 'graph')!;
  expect(graph.when.next).toBe('2026-12-07T12:30:00.000Z');
  expect(graph.skipped).toBe(1);
  expect(graph.controls.toggle).toEqual(['loop', 'trigger', 'retire', 'sys-loop']);
  const user = all.find(t => t.id === 's-user')!;
  expect(user.lastResult).toEqual({ status: 'ok', at: '2026-12-06T13:00:00Z' });
  expect(user.controls.toggle).toEqual(['schedule', 'disable', 's-user']);
  expect(all.find(t => t.source === 'chat-schedule')!.controls.runNow).toEqual(['workflow', 'run', 'chat-schedule-abc']);

  const view = triggers.nexusTriggerView!(all);
  expect(view.triggers.map(t => t.owner)).toEqual(['user', 'user', 'user']);
  expect(view.folded).toEqual({ system: 1 });
  const lines = triggers.renderNexusTriggerLines!(view);
  expect(lines[0]).toBe('Nexus Triggers (넥서스 트리거) · user 3 · system 1 (folded)');
  expect(lines.some(l => l.includes('▸ system 1 folded'))).toBe(true);
  const open = triggers.renderNexusTriggerLines!(triggers.nexusTriggerView!(all, { showSystem: true }));
  expect(open.some(l => l.includes('sys-loop'))).toBe(true);
});

test('CLI · daemon route · Triggers screen show the same one list', async () => {
  const root = universe();
  seedFourSources(root);
  const cli = await simCli(['nexus', 'triggers', 'list', '--state-root', root, '--json'], { allowPaths: [['nexus', 'triggers', 'list']], stateRoot: root });
  expect(cli.exitCode).toBe(0);
  const viaCli = JSON.parse(cli.stdout) as triggers.NexusTriggerView;
  expect(viaCli.counts).toEqual({ user: 3, system: 1 });
  expect(viaCli.triggers.map(t => t.source).sort()).toEqual(['chat-schedule', 'schedule', 'watch']);

  const res = await triggers.handleNexusTriggers(new Request('http://nexus/v1/nexus/triggers?all=1'), { noAuth: true }, root);
  expect(res.status).toBe(200);
  const viaHttp = await res.json() as triggers.NexusTriggerView;
  expect(viaHttp.triggers.map(t => t.source).sort()).toEqual(['chat-schedule', 'graph', 'schedule', 'watch']);
  expect(viaHttp.triggers.at(-1)!.owner).toBe('system');

  const screen = triggers.nexusTriggersScreen(root);
  const text = await simCli(['nexus', 'triggers', 'list', '--state-root', root], { allowPaths: [['nexus', 'triggers', 'list']], stateRoot: root });
  expect(screen.lines.join('\n')).toBe(text.stdout.trim());
  const unfold = screen.onEvent({ name: 'a' });
  expect(unfold.kind).toBe('consumed');
  (unfold as { callback?: () => void }).callback?.();
  expect(screen.showSystem).toBe(true);
  expect(screen.lines.some(l => l.includes('[system] sys-loop'))).toBe(true);
}, 60_000); // The first simCli call loads the full CLI, as in the three-seed Nexus scene.

test('the legacy /v1/triggers workflow snapshot is unchanged (E1)', () => {
  expect(triggers.buildTriggerSnapshot([])).toEqual({ triggers: [], workflowsScanned: 0 });
});
