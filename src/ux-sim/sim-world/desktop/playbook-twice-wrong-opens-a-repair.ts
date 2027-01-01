import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CardStore } from '../../../task-cards/card-store.js';
import { PlaybookRunner, type PlaybookDriver, type PlaybookRunnerOptions } from '../../../kit/test-playbooks/index.js';
import type { SimWorldScenario } from '../types.js';

const recipe = `schema: recipe@1
kind: test
id: sim-send
title: { en: Send, ko: Send }
why: Send a message
area: chat
machines: [windows, mac]
steps:
  - { id: send, do: press, keys: Enter, expect: { contains: sent }, within_s: 0, shot: true }
  - { id: verify, do: wait, expect: { contains: confirmed }, within_s: 0, shot: true }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-TWICE-WRONG-OPENS-A-REPAIR', title: 'Repeated measured playbook failures open one repair goal',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'playbook-repair-'));
    try {
      const book = join(root, 'graphs/test-playbooks'); mkdirSync(book, { recursive: true });
      const file = join(book, 'sim-send.yaml'); writeFileSync(file, recipe);
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      let failure = ''; let tick = 0; let kind = 'windows';
      const driver: PlaybookDriver = { name: 'synthetic', actions: ['press', 'wait'],
        async act(_action, step) { return { text: step.id === failure ? 'broken' : step.id === 'send' ? 'sent' : 'confirmed' }; },
        async shot(step, c) { writeFileSync(join(c.runDir, 'shots', `${step.id}.png`), png); return `${step.id}.png`; } };
      const acquire: NonNullable<PlaybookRunnerOptions['acquireMachine']> = () => ({ row: { id: `sim-${kind}`, kind, processor: 'arm64', entry: { ssh: 'sim' }, purposes: ['chat'], snapshot: 'clean', owner: 'SIM' }, reason: 'sim', lease: {} });
      const makeRunner = (state: string) => new PlaybookRunner({ root, stateRoot: join(root, state), now: () => new Date(1700000000000 + tick++ * 1000), drivers: { windows: driver, mac: driver }, commit: 'abcdef1', acquireMachine: acquire, releaseMachine: () => {} });
      const cards = (state: string) => { const store = new CardStore(join(root, state)); try { return store.listCards(); } finally { store.close(); } };
      const runner = makeRunner('positive');
      assert.equal((await runner.run('sim-send')).state, 'ok');
      assert.equal((await runner.run('sim-send', { commit: 'unknown' })).state, 'not-measured');
      assert.equal(cards('positive').length, 0);
      failure = 'send'; const first = await runner.run('sim-send', { commit: 'abcdef2' }); const second = await runner.run('sim-send', { commit: 'abcdef3' });
      assert.equal(first.state, 'wrong'); assert.equal(second.state, 'wrong');
      let goals = cards('positive'); assert.equal(goals.length, 1);
      const body = goals[0]!.sections[0]!.content;
      for (const literal of ['windows', 'send', 'send.png', 'sent', 'broken', first.id, second.id, 'abcdef1', 'abcdef2', 'between']) assert.ok(body.includes(literal), `missing ${literal}`);
      await runner.run('sim-send'); assert.equal(cards('positive').length, 1);
      failure = ''; const pass = await runner.run('sim-send'); goals = cards('positive');
      assert.ok(goals[0]!.sections.some(s => s.content.includes(pass.id)));
      // Different failing steps cannot form a pair.
      const different = makeRunner('different'); await different.run('sim-send'); failure = 'send'; await different.run('sim-send'); failure = 'verify'; await different.run('sim-send'); assert.equal(cards('different').length, 0);
      // A changed recipe invalidates a pair even when the step name is unchanged.
      const changed = makeRunner('changed'); failure = ''; await changed.run('sim-send'); failure = 'send'; await changed.run('sim-send'); writeFileSync(file, recipe.replace('why: Send a message', 'why: Changed recipe')); await changed.run('sim-send'); assert.equal(cards('changed').length, 0);
      writeFileSync(file, recipe);
      // Both systems can independently exhibit the same break, without being mixed into a pair.
      const systems = makeRunner('systems'); kind = 'windows'; failure = ''; await systems.run('sim-send'); kind = 'mac'; await systems.run('sim-send'); failure = 'send'; kind = 'windows'; await systems.run('sim-send'); kind = 'mac'; await systems.run('sim-send'); assert.equal(cards('systems').length, 0); kind = 'windows'; await systems.run('sim-send'); kind = 'mac'; await systems.run('sim-send');
      const both = cards('systems'); assert.equal(both.length, 2); assert.ok(both.some(g => g.title.includes('windows'))); assert.ok(both.some(g => g.title.includes('mac')));
      ctx.recorder.event('desktop.playbook-repair', { goals: 1, first: first.id, second: second.id, bothSystems: both.length });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
