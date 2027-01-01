// SERVER-CLOSE-REOPEN-DOOR — a readiness close keeps its reason and reopens only after a later ready measurement.
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { sanityTick } from '../../../guardian/host-sanity.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SCENE-AUTHOR-4A7538F9F2F7A9CD8C402EF7';
const START = Date.parse('2026-12-23T12:00:00.000Z');
const iso = (minutes: number) => new Date(START + minutes * 60_000).toISOString();

function actor(host: string, at: string, meta: Record<string, unknown>) {
  return {
    event: 'world-actor' as const,
    at,
    by: 'SIM',
    actor: {
      id: 'host:' + host,
      host,
      kind: 'host' as const,
      mode: 'owner' as const,
      registered: true,
      declaredState: 'live' as const,
      meta,
    },
  };
}

function readiness(at: string, verdict: 'ready' | 'not-ready') {
  return { at, verdict, passed: [], failed: verdict === 'ready' ? [] : ['disk'] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVER-CLOSE-REOPEN-DOOR',
  title: 'A server records why it closed and reopens automatically when readiness clears',
  async run(ctx) {
    const root = ctx.universeRoot;
    const ledger = resourceLedgerPath(root);
    const base = { registryState: 'active', tags: ['billing:owned'] };
    const put = (host: string, at: string, meta: Record<string, unknown>) => recordWorldEvents([actor(host, at, meta)], ledger);
    const meta = (host: string) => foldWorld(readResourceLedger(ledger), new Date(START + 10 * 60_000)).actors
      .find(a => a.id === 'host:' + host)!.meta;
    const quiet = {
      panes: () => [],
      federation: () => ({ hosts: [], seats: {}, path: root + '/federation.yaml' }),
    };
    const tick = async (minutes: number) => {
      const result = await sanityTick({
        root,
        ledger,
        now: new Date(START + minutes * 60_000),
        io: { stateRoot: root, policy: loadIncidentPolicy().policy! },
        apply: true,
        ...quiet,
      });
      if (!('reopened' in result)) throw new Error('Sanity tick did not complete an applied run');
      return result;
    };

    put('ours', iso(0), { ...base, registryHealth: 'ready', readiness: readiness(iso(0), 'not-ready') });
    put('theirs', iso(0), { ...base, registryHealth: 'degraded', registryReason: 'DIRECTOR: no new work', readiness: readiness(iso(0), 'ready') });
    const closed = await tick(1);
    const closedMeta = meta('ours');
    const closeCheck = {
      finding: closed.findings.filter(f => f.host === 'ours' && f.kind === 'readiness-gap').map(f => [f.kind, f.detail]),
      health: closedMeta.registryHealth,
      reason: closedMeta.registryReason,
    };

    // This ready row was measured before the close and is not evidence for reopening.
    put('ours', iso(2), { readiness: readiness(iso(0.5), 'ready') });
    const beforeEvidence = await tick(3);
    const beforeEvidenceCheck = {
      reopened: beforeEvidence.reopened,
      health: meta('ours').registryHealth,
    };

    // A later ready measurement clears the recorded readiness condition.
    put('ours', iso(4), { readiness: readiness(iso(4), 'ready') });
    // DOWN-SERVER-COMES-BACK: a failed preparation closed one as «down», a person the other.
    put('unprepared', iso(3), { ...base, registryHealth: 'down', registryReason: '[ladder] boot-failure: spot-onboard failed', readiness: readiness(iso(4), 'ready') });
    put('switched-off', iso(3), { ...base, registryHealth: 'down', registryReason: 'OP: switched off', readiness: readiness(iso(4), 'ready') });
    const reopened = await tick(5);
    const reopenedMeta = meta('ours');
    const otherMeta = meta('theirs');
    const reopenCheck = {
      reopened: reopened.reopened,
      health: reopenedMeta.registryHealth,
      reason: reopenedMeta.registryReason,
      otherHealth: otherMeta.registryHealth,
      otherReason: otherMeta.registryReason,
      down: [meta('unprepared').registryHealth, meta('switched-off').registryHealth],
    };

    // Repeating a healed tick is a no-op: it must not reopen the same host twice.
    const repeated = await tick(6);
    const repeatedCheck = { reopened: repeated.reopened, health: meta('ours').registryHealth };
    ctx.recorder.event('server-close-reopen-door', {
      cell: CELL,
      close: closeCheck,
      beforeEvidence: beforeEvidenceCheck,
      reopen: reopenCheck,
      repeated: repeatedCheck,
    });

    const expectedClose = {
      finding: [['readiness-gap', 'disk']],
      health: 'degraded',
      reason: 'readiness-gap disk',
    };
    const expectedBeforeEvidence = { reopened: [], health: 'degraded' };
    const expectedReopen = {
      reopened: ['ours', 'unprepared'],
      health: 'ready',
      reason: `readiness ready at ${iso(4)}, measured after the closing`,
      otherHealth: 'degraded',
      otherReason: 'DIRECTOR: no new work',
      down: ['ready', 'down'],
    };
    const expectedRepeated = { reopened: [], health: 'ready' };
    const diff = JSON.stringify({ closeCheck, expectedClose, beforeEvidenceCheck, expectedBeforeEvidence, reopenCheck, expectedReopen, repeatedCheck, expectedRepeated });
    return JSON.stringify(closeCheck) === JSON.stringify(expectedClose)
      && JSON.stringify(beforeEvidenceCheck) === JSON.stringify(expectedBeforeEvidence)
      && JSON.stringify(reopenCheck) === JSON.stringify(expectedReopen)
      && JSON.stringify(repeatedCheck) === JSON.stringify(expectedRepeated)
      ? { ok: true }
      : { ok: false, reason: 'SERVER-CLOSE-REOPEN-DOOR did not preserve close reason and reopen only after a later ready measurement', diff };
  },
}];
