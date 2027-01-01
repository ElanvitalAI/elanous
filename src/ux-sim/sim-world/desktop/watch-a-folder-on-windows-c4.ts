import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-A-FOLDER-ON-WINDOWS-C4',
  title: 'Folder disappearance is reported once per episode',
  async run(ctx) {
    const { fixture, graph } = parse(readFileSync(new URL('../../worlds/packs/ops/trigger-folder-changed.yaml', import.meta.url), 'utf8'));
    const root = ctx.universeRoot;
    const folder = join(root, 'inbox');
    const moved = join(root, 'offline');
    const declaration = join(root, fixture.declaration);
    mkdirSync(folder);
    writeFileSync(join(root, fixture.recipeFile), '{}');
    writeFileSync(declaration, JSON.stringify(graph));
    let db = openTriggerRegistry(root);
    const cards: string[] = [];
    let failCard = true;
    let runs = 0;
    let now = new Date(fixture.clock);
    const tick = async () => {
      await tickTriggers(db, {
        now: () => now,
        probes: { ...defaultConditionProbes(), now: () => now },
        vars: { stateRoot: root, seatState: root },
        runGraph: async (_decl, _input, runId) => { runs++; return { status: 'done', runId }; },
        postCard: async (_owner, body) => {
          if (failCard) { failCard = false; throw new Error('card service unavailable'); }
          cards.push(body);
          return 'card';
        },
        scheduleAction: async () => { throw new Error('unexpected schedule'); },
      });
      now = new Date(now.getTime() + fixture.tickMs);
    };
    try {
      registerTrigger(db, readTriggerDecl(declaration, root), { now });
      await tick();
      renameSync(folder, moved);
      await tick();
      if (cards.length !== 0) return simWorldFailure(`failed notification: expected no delivered card; got ${cards.length}`);
      await tick();
      db.close();
      db = openTriggerRegistry(root);
      await tick();
      if (Number(cards.length) !== 1 || !cards[0]?.includes(folder)) return simWorldFailure(`first absence: expected one folder card; got ${JSON.stringify(cards)}`);
      renameSync(moved, folder);
      await tick();
      writeFileSync(join(folder, 'complete.json'), 'complete');
      await tick();
      if (runs !== 1) return simWorldFailure(`after return: expected one dispatch; got ${runs}`);
      renameSync(folder, moved);
      await tick();
      if (Number(cards.length) !== 2) return simWorldFailure(`second absence: expected two folder cards; got ${cards.length}`);
      ctx.recorder.event('folder-recovery', { cards: cards.length, runs });
      return { ok: true };
    } finally { db.close(); }
  },
}];
