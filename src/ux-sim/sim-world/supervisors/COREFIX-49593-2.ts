import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readVaccineEvents } from '../../../kit/immune/vaccine.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { recordMemory, rememberTreatment } from '../../../kit/immune/memory-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49593-2', title: 'Raced candidates do not consume the treatment budget', engines: ['graph'],
  async run({ universeRoot: root, seed }) {
    const start = Date.parse('2026-12-19T10:00:00Z'), first = 18000 + seed * 100;
    const queueFile = join(root, 'land-graph', 'train', 'hq-lane.queue'), trainLedger = join(root, 'land-graph', 'train.jsonl');
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune.yaml'), 'utf8')) as { storm: { treatments_per_tick_max: number } };
    const sha = readVaccineEvents().find(event => event.signature.zone === 'queue')?.simReplaySha;
    if (!sha) return simWorldFailure('No shipped queue vaccine proof');
    const prs = Array.from({ length: policy.storm.treatments_per_tick_max + 1 }, (_, i) => first + i);
    for (const pr of prs) {
      const signature = { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: String(pr) } as const;
      const treatment = { action: 'requeue', target: String(pr), undo: 'drop-row' };
      for (let i = 1; i <= 2; i++) recordMemory(rememberTreatment({ signature, treatment, reason: 'verified', simReplaySha: sha },
        { at: new Date(start - i).toISOString(), eventId: `prior-${pr}-${i}`, result: 'success' }), root);
    }
    writeFileSync(queueFile, '');
    const source = JSON.stringify({ at: new Date(start).toISOString(), event: 'train.serve-done', cars: prs, requeued: prs, landed: [], refused: [], culprits: [] });
    writeFileSync(trainLedger, source + '\n' + prs.slice(0, -1).map(pr => JSON.stringify({ event: 'other', detail: String(pr) })).join('\n') + '\n');
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const result = runResidentPulse({ stateRoot: root, now: new Date(start + 1), memory, onlySub: 'patrol',
      probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {},
      supervisors: () => [], post: () => 1, heavy: () => { throw new Error('Unexpected external probe'); }, beat: () => {} });
    const races = readCases(root, 'immune-queue').filter(c => c.meta.reason === 'train-moved-before-write');
    return result.subResult?.actions.includes(`requeue ${prs[prs.length - 1]}`) && readFileSync(queueFile, 'utf8').startsWith(`${prs[prs.length - 1]}|`)
      && races.length === prs.length - 1
      ? { ok: true } : simWorldFailure(`Races consumed the tick budget: ${JSON.stringify(result.subResult)}`);
  },
}];
