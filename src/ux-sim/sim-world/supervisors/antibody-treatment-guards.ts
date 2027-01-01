import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { designAntibody, type AntibodyPolicy, type TreatmentCase } from '../../../kit/immune/b-cell.js';
import type { AntigenSignature } from '../../../kit/immune/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ANTIBODY-TREATMENT-GUARDS',
  title: 'Antibody treatment evidence guards',
  async run(ctx) {
    const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/immune-antibody.yaml'), 'utf8')) as AntibodyPolicy;
    const signature: AntigenSignature = { zone: 'queue', antigen: 'lost-car', cause: 'unloaded', target: '1' };
    const cases7d: TreatmentCase[] = [
      { eventId: '1', signature, at: '2026-12-06T00:00:00.000Z', evidence: 'receipt 1' },
      { eventId: '2', signature, at: '2026-12-07T00:00:00.000Z', evidence: 'receipt 2' },
      { eventId: '3', signature, at: '2026-12-08T00:00:00.000Z', evidence: 'receipt 3' },
    ];
    const input = { signature, why: 'Repeated queue loss', cases7d, bMemory: [], now: '2026-12-09T00:00:00.000Z', policy };
    const accepted = designAntibody(input);
    const duplicate = designAntibody({ ...input, cases7d: [cases7d[0]!, cases7d[0]!, cases7d[1]!] });
    const noEvidence = designAntibody({ ...input, cases7d: [cases7d[0]!, cases7d[1]!, { ...cases7d[2]!, evidence: '' }] });
    const future = designAntibody({ ...input, cases7d: [cases7d[0]!, cases7d[1]!, { ...cases7d[2]!, at: '2026-12-10T00:00:00.000Z' }] });
    const ok = accepted.goals.length === 1 && duplicate.goals.length === 0 && noEvidence.goals.length === 0 && future.goals.length === 0;
    ctx.recorder.event('antibody.treatment-guards', { ok });
    return ok ? { ok: true } : simWorldFailure('Treatment evidence guards failed');
  },
}];
