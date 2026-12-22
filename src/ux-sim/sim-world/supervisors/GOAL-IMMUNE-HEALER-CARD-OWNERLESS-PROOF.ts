import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAudit } from '../../../kit/landing-audit/live.js';
import { cardAssignments } from '../../../kit/immune/card-ownerless.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export async function proveOwnerless(root: string) {
  const now = new Date('2026-12-21T12:00:00Z');
  const catalog = loadChaosCatalog();
  const drill = await runDrill(catalog, 'org.ownerless-cards', { universe: 'sim', root: join(root, 'chaos'), now });
  assert.equal(drill.verdict, 'PASS');
  assert.equal(drill.healedBy, 'COS');
  assert.equal(drill.reinject?.mttrMin, 2);
  const state = join(root, 'edges');
  mkdirSync(join(state, 'land-graph'), { recursive: true });
  const card = { at: now.toISOString(), event: 'card', pr: 907, head: 'a'.repeat(40), cls: 'held', body: 'Orphan', to: [] };
  writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), [card, card,
    { ...card, pr: 908, to: ['COS'] }, { ...card, pr: 909, why: 'incident mail (case existing)' },
    { ...card, pr: 910, mode: 'shadow' }, { ...card, pr: 911, synthetic: true }].map(r => JSON.stringify(r)).join('\n') + '\n');
  const mailbox = new MsgStore(join(state, 'mail.db'), { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, readers: null });
  try {
    const tick = (rc: number) => runAudit({ stateRoot: state, nowMs: now.getTime(), branchOf: () => null,
      run: argv => {
        if (argv.includes('--config-dir')) {
          calls.push([...argv]);
          const arg = (name: string) => argv[argv.indexOf(name) + 1]!;
          if (rc === 0) mailbox.appendWithProvenance({ from: arg('--from'), to: arg('--to'), kind: arg('--kind'), body: arg('--body') }, arg('--origin-key'));
        }
        return { rc, out: rc ? 'delivery failed' : 'delivered' };
      } });
    const calls: string[][] = [];
    tick(1);
    assert.equal(cardAssignments(state).length, 0, 'failed delivery must not claim healing');
    calls.length = 0;
    tick(0); tick(0);
    assert.equal(calls.length, 1, 'one delivery across duplicate rows and repeated ticks');
    assert.equal(calls[0]![calls[0]!.indexOf('--to') + 1], 'COS');
    assert.equal(calls[0]![1], state, 'delivery stays in the injected universe');
    const assignments = cardAssignments(state);
    assert.equal(assignments.length, 1);
    assert.equal(assignments[0]!.owner, 'COS');
    assert.equal(assignments[0]!.pr, 907);
    // Simulate a crash after durable mail delivery but before the assignment receipt was written.
    writeFileSync(join(state, 'cos', 'card-assignments.jsonl'), '');
    tick(0);
    assert.equal(cardAssignments(state).length, 1);
    assert.equal(mailbox.list('COS').length, 1, 'retry must not duplicate durable mail');
    return { assignments: 1, deliveryRetry: true, crashRetry: true, processLifecycle: 'n/a: no process lifecycle changes' };
  } finally { mailbox.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-HEALER-CARD-OWNERLESS-PROOF',
  title: 'Chaos ownerless card receives one durable owner through the live audit',
  async run(ctx) {
    try {
      ctx.recorder.event('immune.card-ownerless', await proveOwnerless(ctx.universeRoot));
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'ownerless card repair failed', diff: String(error) }; }
  },
}];
