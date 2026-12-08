import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './remote-startup.js';
import { universeWorld } from './remote-test-universe.js';

test('a mismatched cached checkout is rebuilt before the next startup', async () => {
  const world = universeWorld();
  try {
    const host = Object.keys(world.homes)[0]!;
    const head = world.git(world.tree, 'rev-parse', 'HEAD');
    const port = world.port(world.capture);
    const run = () => port.runRemote({
      taskId: 'cache-repair', description: '', prompt: '', subagentType: 'command', depth: 0,
      argv: ['git', 'rev-parse', 'HEAD'],
    }, host, 'child-harness');
    expect((await run()).output.trim()).toBe(head);
    const cache = join(world.homes[host]!, 'fleet-repo', '.universe-cache', head);
    writeFileSync(join(cache, 'app.txt'), 'wrong\n');
    world.git(cache, 'commit', '-am', 'mismatched cache');
    expect((await run()).output.trim()).toBe(head);
    expect(world.logs.at(-1)?.lines).toContain(`cache-fetch ${head}`);
  } finally {
    world.done();
  }
});

test('the focused SimKit scene observes every startup and failure', async () => {
  const events: string[] = [];
  const scene = simWorldScenarios[0]!;
  const outcome = await scene.run({
    world: 'worker', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot: '/nonexistent', random: () => 0.5,
    recorder: { event: (name: string) => { events.push(name); } },
    device: () => { throw new Error('no device needed'); },
  } as never);
  expect(outcome).toEqual({ ok: true });
  expect(events).toEqual(['startup', 'startup', 'startup', 'cache-repair', 'reassignment', 'config-failure', 'state-failure']);
}, 30_000);
