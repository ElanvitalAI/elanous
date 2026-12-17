import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triage } from '../../../kit/elan-ledger/index.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as proof } from './goal-actor-resolve-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACTOR-RESOLVE',
  title: 'Skip stale prescription actors in the issuing tick',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'assignment');
    const now = new Date('2026-12-17T04:00:00.000Z');
    const tick = (id: string, at: string) => {
      const home = join(root, 'loop-agents', id);
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at }));
    };
    const issue = (id: string, elan = 'DOCTOR') => triage(root, 'default', { elan: 'doctor' }, {
      id, elan, actor: 'role:DSP/assign', succession: ['BRD', 'TC'], door: 'rx.open',
      kpi: 'faults', symptom: 'queue stalled', verify: 'faults <= 0', due: '2026-12-17T05:00:00.000Z',
    }, now);
    const fresh = '2026-12-17T03:59:00.000Z';
    const stale = '2026-12-16T00:00:00.000Z';
    tick('dsp', fresh);
    tick('brd', fresh);
    tick('tc-super-agent', fresh);
    issue('primary');
    tick('dsp', stale);
    issue('deputy');
    tick('brd', stale);
    issue('captain');
    tick('tc-super-agent', stale);
    issue('op');
    // OP is a person seat. When OP issued the prescription it cannot own it.
    issue('director', 'OP');
    const rows = readFileSync(join(root, 'elan/doctor/rx.jsonl'), 'utf8').trim().split('\n').map(line => {
      const { actor, step, status, at } = JSON.parse(line);
      return [actor, step, status, at];
    });
    ctx.recorder.event('actor-resolve.first-writes', { rows });
    const expected = [
      ['role:DSP/assign', 0, 'open', '2026-12-17T04:00:00.000Z'],
      ['BRD', 1, 'handoff', '2026-12-17T04:00:00.000Z'],
      ['TC', 2, 'handoff', '2026-12-17T04:00:00.000Z'],
      ['OP', 3, 'handoff', '2026-12-17T04:00:00.000Z'],
      ['DIRECTOR', 4, 'handoff', '2026-12-17T04:00:00.000Z'],
    ];
    if (JSON.stringify(rows) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'Wrong actor at issuance', diff: JSON.stringify(rows) };
    }
    // The contract's chaos scene runs the conformity monkey, legacy supervisor tick and reporting hook.
    return proof[0]!.run(ctx);
  },
}];
