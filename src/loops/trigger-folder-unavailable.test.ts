import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from './trigger-registry.js';

test('folder disappearance is reported once per episode and recovers after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'folder-unavailable-'));
  const { fixture, graph } = parse(readFileSync(new URL('../ux-sim/worlds/packs/ops/trigger-folder-changed.yaml', import.meta.url), 'utf8'));
  const original = graph.loop.trigger.condition.predicate;
  graph.loop.trigger.condition.predicate = { kind: 'all', of: [original, { ...original, path: '{stateRoot}/inbox2' }] };
  const folder = join(root, 'inbox');
  const moved = join(root, 'offline');
  const second = join(root, 'inbox2');
  const secondMoved = join(root, 'offline2');
  const declaration = join(root, fixture.declaration);
  mkdirSync(folder);
  mkdirSync(second);
  writeFileSync(join(root, fixture.recipeFile), '{}');
  writeFileSync(declaration, JSON.stringify(graph));
  let db = openTriggerRegistry(root);
  const cards: string[] = [];
  let failCard = true;
  let now = new Date(fixture.clock);
  const tick = async () => {
    const events = await tickTriggers(db, {
      now: () => now,
      probes: { ...defaultConditionProbes(), now: () => now },
      vars: { stateRoot: root, seatState: root },
      runGraph: async (_decl, _input, runId) => ({ status: 'done', runId }),
      postCard: async (_owner, body) => {
        if (failCard) { failCard = false; throw new Error('card service unavailable'); }
        cards.push(body);
        return 'card';
      },
      scheduleAction: async () => { throw new Error('unexpected schedule'); },
    });
    now = new Date(now.getTime() + fixture.tickMs);
    return events;
  };
  try {
    registerTrigger(db, readTriggerDecl(declaration, root), { now });
    await tick();
    renameSync(folder, moved);
    await tick();
    expect(cards).toHaveLength(0);
    await tick();
    db.close();
    db = openTriggerRegistry(root);
    await tick();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toContain(folder);
    renameSync(moved, folder);
    await tick();
    renameSync(folder, moved);
    await tick();
    expect(cards).toHaveLength(2);
    renameSync(moved, folder);
    await tick();
    renameSync(second, secondMoved);
    await tick();
    expect(cards).toHaveLength(3);
    expect(cards[2]).toContain(second);
    renameSync(folder, moved);
    await tick();
    expect(cards).toHaveLength(4);
    renameSync(moved, folder);
    await tick();
    renameSync(folder, moved);
    await tick();
    expect(cards).toHaveLength(5);
    expect(cards[4]).toContain(folder);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
