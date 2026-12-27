import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { rememberTreatment, reinforce, recall, loadMemoryPolicy } from '../../../kit/immune/memory-ledger.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { join } from 'node:path';
import { runAudit, readAudits } from '../../../kit/landing-audit/live.js';
import { cardAssignments } from '../../../kit/immune/card-ownerless.js';
import type { Actor, LiaisonEvent } from '../../../kit/liaison/index.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export function checkFaults(root: string): string[] {
  const probe = spawnSync(process.execPath, [join(import.meta.dir, 'COREFIX-49682-fixture.ts'), root], { encoding: 'utf8' });
  if (probe.status !== 0) return [`fixture: expected successful execution, observed ${probe.stderr || `exit ${probe.status}`}`];
  try { return JSON.parse(probe.stdout.trim()) as string[]; }
  catch (e) { return [`fixture: expected JSON result, observed ${String(e)}`]; }
}

export function checkFaultsWithFixture(root: string, actors: Map<string, Actor>, events: LiaisonEvent[]): string[] {
  const failures: string[] = [];
  const check = (part: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const now = Date.parse('2026-12-21T12:00:00Z');
  const card = { at: new Date(now).toISOString(), event: 'card', pr: 907, head: 'a'.repeat(40), cls: 'corefix-49682', body: 'first', to: [] };
  const actor = actors.get('COS');
  if (!actor) throw new Error('COS actor missing from liaison map');
  const event = { kind: 'corefix-49682', match: /^corefix-49682$/, owner: 'COS', subscribers: [], also: [], ownerDeclared: null, declaredSubscribers: null } satisfies LiaisonEvent;
  events.unshift(event);
  const runCase = (name: string, cards: readonly object[], fn: (state: string, tick: () => void, mail: MsgStore) => void) => {
    const state = join(root, name); mkdirSync(join(state, 'land-graph'), { recursive: true });
    writeFileSync(join(state, 'land-graph', 'ledger.jsonl'), cards.map(r => JSON.stringify(r)).join('\n') + '\n');
    const mail = new MsgStore(join(state, 'mail.db'), { addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null, readers: null });
    const tick = () => { runAudit({ stateRoot: state, nowMs: now, branchOf: () => null, run: argv => {
      if (argv.includes('--config-dir')) {
        const arg = (name: string) => argv[argv.indexOf(name) + 1]!;
        mail.appendWithProvenance({ from: arg('--from'), to: arg('--to'), kind: arg('--kind'), body: arg('--body') }, arg('--origin-key'));
      }
      return { rc: 0, out: 'ok' };
    } }); };
    try { fn(state, tick, mail); } catch (e) { failures.push(`${name}: expected audit to complete, observed ${String(e)}`); } finally { mail.close(); }
  };
  try {
    runCase('distinct', [card, { ...card, body: 'second' }, { ...card, pr: 908, to: ['OP'] }], (state, tick, mail) => {
      tick(); check('distinct assignments', 2, cardAssignments(state).length); check('distinct mail', 2, mail.list('COS').length);
      check('already owned card', 0, cardAssignments(state).filter(r => r.pr === 908).length);
    });
    runCase('legacy', [card, { ...card, body: 'second' }], (state, tick, mail) => {
      mkdirSync(join(state, 'cos'), { recursive: true });
      const key = JSON.stringify([card.at, card.pr, card.head, card.cls]);
      writeFileSync(join(state, 'cos', 'card-assignments.jsonl'), JSON.stringify({ key, owner: 'COS', to: ['COS'], pr: card.pr }) + '\n');
      tick(); tick();
      check('legacy new mail', 1, mail.list('COS').length);
      check('legacy distinct second', true, mail.list('COS').some(m => m.body.includes('second')));
    });
    runCase('recovery', [card], (state, tick, mail) => {
      tick(); writeFileSync(join(state, 'cos', 'card-assignments.jsonl'), ''); event.owner = 'OP'; tick();
      check('recovery original mail', 1, mail.list('COS').length); check('recovery duplicate mail', 0, mail.list('OP').length);
      check('recovery owner', 'COS', cardAssignments(state)[0]?.owner); event.owner = 'COS';
    });
    for (const [name, cards] of [['empty', []], ['unavailable', [card]]] as const) {
      runCase(name, cards, (state, tick) => {
        actors.delete('COS');
        try { tick(); check(`${name} audit`, 1, readAudits(state).length); check(`${name} assignments`, 0, cardAssignments(state).length); }
        finally { actors.set('COS', actor); }
        if (cards.length) { tick(); check('unavailable retry', 1, cardAssignments(state).length); }
      });
    }
  } finally { actors.set('COS', actor); events.splice(events.indexOf(event), 1); }
  const probe = spawnSync(process.execPath, [join(import.meta.dir, 'COREFIX-49682-map-probe.ts'), join(root, 'map-probe')], { encoding: 'utf8' });
  try { if (probe.status !== 0) throw new Error(probe.stderr || `exit ${probe.status}`); failures.push(...JSON.parse(probe.stdout.trim())); }
  catch (e) { failures.push(`map probe: expected completed checks, observed ${String(e)}`); }
  const signature = { zone: 'ledger' as const, antigen: 'ledger.card-ownerless', cause: 'empty-owner', target: '907' };
  const seed = rememberTreatment({ signature, reason: 'ownerless', treatment: { action: 'assign-owner', target: '907', undo: 'remove-assignment' }, simReplaySha: 'a'.repeat(40) }, { at: new Date(now).toISOString(), eventId: 'success', result: 'success' });
  const initial = recall(signature, [seed], loadMemoryPolicy(), now);
  check('E1 initial grade', 'auto', initial.kind === 'hit' ? initial.row.body.grade : initial.kind);
  const falsePositives = [1, 2].map(n => reinforce(seed.key, { at: new Date(now + n * 1000).toISOString(), eventId: `false-${n}`, result: 'false-positive' }));
  const recalled = recall(signature, [seed, ...falsePositives], loadMemoryPolicy(), now + 3000);
  check('E1 false positive grade', 'signal-only', recalled.kind === 'hit' ? recalled.row.body.grade : recalled.kind);
  check('E1 false positive count', 2, recalled.kind === 'hit' ? recalled.row.body.falsePositives : null);
  return failures;
}

export async function checkChaos(root: string): Promise<string[]> {
  const failures: string[] = [];
  for (const part of ['C1', 'U1']) {
    try {
      const state = join(root, `chaos-${part}`);
      const now = new Date('2026-12-21T12:00:00Z');
      const result = await runDrill(loadChaosCatalog(), 'org.ownerless-cards', { universe: 'sim', root: state, now });
      const assignments = cardAssignments(state).filter(r => r.at === '2026-12-21T12:02:00.000Z' && r.pr === 907);
      if (result.detectedBy !== 'COS' || result.healedBy !== 'COS' || assignments.length !== 1)
        failures.push(`${part} chaos: expected COS detection and COS healing with 1 assignment, observed ${JSON.stringify({ detected: result.detectedBy, healed: result.healedBy, assignments: assignments.length })}`);
    } catch (e) { failures.push(`${part} chaos: expected COS detection and 1 assignment, observed ${String(e)}`); }
  }
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-49682', title: 'Ownerless card audit repair', async run(ctx) {
  const failures = [...checkFaults(ctx.universeRoot), ...await checkChaos(ctx.universeRoot)];
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
} }];
