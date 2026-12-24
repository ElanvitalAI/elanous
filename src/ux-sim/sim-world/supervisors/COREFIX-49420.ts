import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios as original } from './recard-named-retry-fix.js';
import type { SimWorldScenario } from '../types.js';

function exercise(root: string, mode: 'throw' | 'false' | 'success') {
  mkdirSync(root, { recursive: true });
  const id = 'NTS-LANDED';
  writeFileSync(join(root, 'ledger.json'), JSON.stringify({ goals: { [id]: {
    id, version: '9.18.0', kind: 'implement', world: 'ops', priority: 'P2', title: 't', done: 'd', route: 'goal',
    why: 'unclassified', status: 'carded', attempts: 0, at: '2026-12-16T05:00:00.000Z', triedHosts: [],
    cls: 'unclassified', goal: 'old text', summary: 'Error: HQ relay mission: nothing to ship',
  } }, batches: {}, pregates: {} }));
  const shipped = loadFleetConductorPolicy();
  const policy = { ...shipped, autopsy: { ...shipped.autopsy, recardPerTick: 1 } };
  let attempt = 0;
  const ports = {
    mainSubjectsRead: () => ['[OP] NTS-LANDED — fixed (#47500)'],
    evidenceAdd: (_v: string, cell: string, line: string) => {
      attempt++;
      if (attempt === 1 && mode === 'throw') throw new Error('evidence write failed');
      if (attempt === 1 && mode === 'false') return false;
      appendFileSync(join(root, 'evidence.txt'), `${cell} ${line}\n`);
      return true;
    },
  } as unknown as ConductorPorts;
  const deps = { dir: root, now: new Date('2026-12-17T01:10:00.000Z'), runId: 'sim-49420', policy, ports };
  const snapshot = () => {
    const g = readLedger({ dir: root }).goals[id]!;
    const evidence = existsSync(join(root, 'evidence.txt')) ? readFileSync(join(root, 'evidence.txt'), 'utf8').trim().split('\n').length : 0;
    return { status: g.status, cls: g.cls, attempts: g.attempts, pr: g.pr ?? null, evidence };
  };
  let error: string | null = null;
  try { nodeRoute(deps); } catch (e) { error = String(e); }
  const first = snapshot();
  const events = existsSync(join(root, 'events.jsonl')) ? readFileSync(join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s).kind) : [];
  if (mode !== 'success') nodeRoute(deps);
  return { error, first, unwritten: events.filter(k => k === 'on-main-judge-unwritten').length, next: snapshot(), calls: attempt };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49420', title: 'Evidence write exceptions preserve the landed card for a later route tick',
  async run(ctx) {
    const failures: string[] = [];
    const expectedFirst = { status: 'carded', cls: 'unclassified', attempts: 0, pr: null, evidence: 0 };
    const expectedDone = { status: 'failed', cls: 'relay-nothing-to-ship:on-main', attempts: 0, pr: 47500, evidence: 1 };
    for (const mode of ['throw', 'false', 'success'] as const) {
      try {
        const got = exercise(join(ctx.universeRoot, `evidence-${mode}`), mode);
        const expected = { error: null, first: mode === 'success' ? expectedDone : expectedFirst, unwritten: mode === 'success' ? 0 : 1, next: expectedDone, calls: mode === 'success' ? 1 : 2 };
        if (JSON.stringify(got) !== JSON.stringify(expected)) failures.push(`C1 ${mode} evidence route: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(got)}`);
      } catch (e) { failures.push(`C1 ${mode} evidence route: expected route to complete, observed ${String(e)}`); }
    }
    try {
      const result = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
      if (!result.ok) failures.push(`rows C1 E1 U1: expected green, observed ${result.diff ?? result.reason}`);
    } catch (e) { failures.push(`rows C1 E1 U1: expected green, observed ${String(e)}`); }
    return failures.length ? { ok: false, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true };
  },
}];
