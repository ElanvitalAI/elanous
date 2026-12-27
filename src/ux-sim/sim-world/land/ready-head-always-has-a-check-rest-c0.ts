// Preserve the delivered receipt-supply contract and exercise a fresh ready head through the land tick.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as supplyScenes } from './land-30-receipt-supply.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'READY-HEAD-ALWAYS-HAS-A-CHECK-REST-C0',
  title: 'Every ready head receives a check before landing',
  async run(ctx) {
    // E1: retain the delivered one-hour, RED-exclusion and per-head reuse contract.
    const previous = await supplyScenes[0]!.run(ctx);
    if (!previous.ok) return previous;

    // U1: the real tick receives a new ready PR without a same-head check.
    const root = join(ctx.universeRoot, 'fresh');
    mkdirSync(root, { recursive: true });
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const now = Date.parse('2026-12-09T13:00:00Z');
    const store = fileDeskStore(join(root, 'gate-desk'), () => now);
    const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const pr = { number: 60123, head, state: 'OPEN' as const, base: 'main', draft: false, title: 'Ready', author: 'TC', files: ['src/example.ts'] };
    let merges = 0;
    const deps: LandDeps = {
      now: () => new Date(now), stateRoot: root, mode: 'live', slots: 1, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => null, olderReceiptHead: () => null,
      focused: () => 'unreadable', security: () => [], land: async () => { merges++; return { rc: 0, text: 'merged' }; },
      post: () => {}, record: () => {},
      rehome: rehomeDesk(store, kinds, 16, () => ({ stranded: false, why: 'available' }), () => now),
    };
    const first = await tickLand(deps);
    const second = await tickLand(deps);
    const jobs = store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status]);
    // C1: the simulated land device must request exactly one check and never land an unchecked head.
    if (JSON.stringify(jobs) !== JSON.stringify([['pregate-light', '60123', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'queued']]) ||
        first.rehome?.requested !== 1 || second.rehome?.outcomes[0]?.action !== 'in-flight' || merges !== 0 || first.landed.length !== 0) {
      return simWorldFailure(JSON.stringify({ jobs, first: first.rehome, second: second.rehome, merges }), 'Ready head was not checked exactly once before landing');
    }
    return { ok: true };
  },
}];
