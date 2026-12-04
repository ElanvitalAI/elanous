// Done-when 1: wake creates an active Elan and steer delivers a note through its shared ledger.
// Done-when 2: ask the world adapter and sense its repo fact with its guide provenance.
// Done-when 3: signal writes the literal event to the shared board with its resolved owner.
// Done-when 4: elan status displays both the sensed repo fact and the emitted signal body.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { askWorld, minimalWorld, overlayGuideWorkdir } from '../../../loop-agent/v5/world.js';
import { createSignalPort } from '../../../loop-agent/v5/signals.js';
import { elanStatusLines, elanStatusRow } from '../../../kit/elan-resident/status.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-COMM-PROTOCOL',
  title: 'Elan communication verbs share state and expose sensing and signals',
  async run(ctx) {
    const now = () => new Date('2026-12-03T12:30:00.000Z');
    const root = ctx.universeRoot;
    const repo = join(root, 'fake-repo');
    mkdirSync(repo, { recursive: true });
    const base = minimalWorld({ stateRoot: root, localOrgan: 'fake-organ', cwd: root, universe: 'sim', envKeep: [] });
    const ledger = createElanLedger(base.ledgerRoot, now);
    ctx.recorder.step('wake and steer');
    const claim = ledger.claim({ template: 'scout', area: 'test-area', goal: 'inspect', owner: 'operator', parent: null, holder: 'holder', maxActive: 1, staleMs: 60000, reuse: null });
    if (!claim.ok) return { ok: false, reason: 'wake or steer did not reach the shared ledger', diff: `wake refused: ${claim.refused}` };
    ledger.requestNote(claim.row.id, 'operator', 'inspect gate');
    const notes = ledger.takeNotes(claim.row.id, 'holder');
    ctx.recorder.event('elan-comm.wake-steer', { state: ledger.get(claim.row.id)?.state, notes });
    if (ledger.get(claim.row.id)?.state !== 'active' || JSON.stringify(notes) !== '[{"from":"operator","text":"inspect gate"}]')
      return { ok: false, reason: 'wake or steer did not reach the shared ledger', diff: 'expected active Elan and operator note inspect gate' };

    ctx.recorder.step('ask and sense');
    const guideWorld = { ...overlayGuideWorkdir(base, { version: 3, adapter: 'fixture', workdir: { repo } }), name: 'fixture-world', minimal: false,
      signalBoard: join(root, 'nexus', 'signals.jsonl'), receptors: () => ({ owner: 'guardian', subscribers: ['operator'] }) };
    const answer = await askWorld(async () => guideWorld, { template: 'scout', goal: 'inspect', ladder: [], secretScope: [], signals: ['state.health'], needs: [] }, () => base);
    const fact = answer.world.workdir?.repo;
    ctx.recorder.event('elan-comm.sense', { fact, reason: answer.reason });
    if (fact?.value !== repo || fact.source !== 'world-guide v3 (fixture)' || answer.reason !== 'world guide answered (fixture-world)')
      return { ok: false, reason: 'world adapter did not provide the sensed repo fact', diff: 'expected fixture repo and world-guide v3 (fixture) provenance' };

    ctx.recorder.step('signal shared board');
    const port = createSignalPort({ world: answer.world, elan: claim.row.id, template: 'scout', now, log: (event, data) => ctx.recorder.event(event, data) });
    port.emit('state.health', 'gate sensor offline');
    const line = JSON.parse(readFileSync(join(root, 'nexus', 'signals.jsonl'), 'utf8').trim());
    ctx.recorder.event('elan-comm.board', { kind: line.kind, body: line.body, owner: line.owner, held: line.held, to: line.to });
    if (line.kind !== 'state.health' || line.body !== 'gate sensor offline' || line.owner !== 'guardian' || line.held !== false || line.to !== 'board')
      return { ok: false, reason: 'signal did not reach the shared board', diff: 'expected state.health gate sensor offline on board owned by guardian' };

    ctx.recorder.step('status exposes sensing and signal');
    const status = elanStatusLines([elanStatusRow('scout', join(root, 'loop-agents', 'scout'), {})], now().getTime()).join('\n');
    ctx.recorder.event('elan-comm.status', { status });
    if (!status.includes(repo) || !status.includes('gate sensor offline'))
      return { ok: false, reason: 'elan status does not display sensed fact and signal', diff: `expected repo ${repo} and signal gate sensor offline in status; got ${status.replaceAll('\n', ' | ')}` };
    return { ok: true };
  },
}];
