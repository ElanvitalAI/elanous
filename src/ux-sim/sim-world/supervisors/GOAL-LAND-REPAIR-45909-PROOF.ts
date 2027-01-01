// LAND-REPAIR-45909 proof: the real sim door diagnoses a red TC incident, stays red
// without the fix, and turns green after the same saved scene receives the fix patch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  diagnoseFromSource,
  doorExitCode,
  loadSimDoorPolicy,
  readFh,
  verifyScene,
  type FhRow,
} from '../../elan-sim/door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-LAND-REPAIR-45909-PROOF';
const INCIDENT = 'land-stall:tc-front';
const FIX_BODY = 'ready→claim 경로의 기술적 차단 요인을 확인해 칸으로 고쳐 주세요';
const EXPECT = [{ kind: 'acted', row: 'fleet-goal', to: 'DSP' }];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'The sim door stays red until the saved incident fix reaches TC',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadSimDoorPolicy();
    const cases = join(root, 'cases');
    mkdirSync(cases, { recursive: true });
    const incident = (id: string, owner: string) => JSON.stringify({
      schema: 'case-ledger/1', id, domain: 'incident', state: 'detected', at: '2026-12-13T07:00:00.000Z',
      by: 'proof', why: 'synthetic outside world', subject: `[proof] ${id}`, owner, slaMin: 30, meta: { severity: 'P0', count: 3 },
    });
    writeFileSync(join(cases, 'incident.jsonl'), incident('unrelated', 'GUARDIAN') + '\n');
    writeFileSync(join(cases, 'incident.jsonl.1'), [incident(INCIDENT, 'TC'), incident('stage-balance:cos', 'COS')].join('\n') + '\n');

    const diagnosis = await diagnoseFromSource('auto', INCIDENT, {
      stateRoot: root, postAs: 'GUARDIAN', mail: () => [], expect: EXPECT,
      now: new Date('2026-12-13T08:00:00Z'),
    });
    if (diagnosis.door.brokenAt !== 'act' || diagnosis.receipt?.verdict !== 'fail' || doorExitCode(diagnosis) !== 0) {
      return simWorldFailure(`diagnosis did not record the red act link: ${JSON.stringify({ brokenAt: diagnosis.door.brokenAt, verdict: diagnosis.receipt?.verdict, exit: doorExitCode(diagnosis) })}`);
    }

    const diagnoseRow = diagnosis.posted?.id;
    if (!diagnoseRow || !diagnosis.door.sceneFile) return simWorldFailure('diagnosis did not save and post its scene');
    const ledger = join(root, policy.ledgerPath);
    mkdirSync(dirname(ledger), { recursive: true });
    const prescription = 'fh:prescribe:land-stall:tc-front:2026-12-13T08:05';
    const rx: FhRow = {
      v: 1, id: prescription, at: '2026-12-13T08:05:00.000Z', kind: 'prescribe', from: 'GUARDIAN',
      class: 'other', subject: INCIDENT, severity: 'P0', owner: 'TC', parent: diagnoseRow, body: 'route the request to TC',
    };
    writeFileSync(ledger, `${readFh(root, policy).map(row => JSON.stringify(row)).join('\n')}${readFh(root, policy).length ? '\n' : ''}${JSON.stringify(rx)}\n`);

    const red = await verifyScene('auto', prescription, { stateRoot: root, postAs: 'OP', now: new Date('2026-12-13T08:10:00Z') });
    if (red.receipt?.verdict !== 'fail' || doorExitCode(red) !== 1) {
      return simWorldFailure(`unfixed scene did not stay red: ${JSON.stringify({ verdict: red.receipt?.verdict, exit: doorExitCode(red) })}`);
    }

    const fix = join(root, 'fix.yaml');
    writeFileSync(fix, `ticks:\n  - mail:\n      - { id: 2, from: BRD, kind: request, refs: ["incident:landing-audit-door:pregate-head:review-must-open"], body: "${FIX_BODY}" }\n`);
    const green = await verifyScene('auto', prescription, { stateRoot: root, fix, postAs: 'OP', now: new Date('2026-12-13T08:20:00Z') });
    if (green.receipt?.verdict !== 'pass' || green.door.brokenAt !== 'none' || green.door.chain.find(link => link.link === 'act')?.ok !== true || doorExitCode(green) !== 0) {
      return simWorldFailure(`fixed scene did not turn green: ${JSON.stringify({ verdict: green.receipt?.verdict, brokenAt: green.door.brokenAt, exit: doorExitCode(green) })}`);
    }

    const cos = await diagnoseFromSource('auto', 'stage-balance:cos', { stateRoot: root, mail: () => [] });
    if (cos.door.agent !== 'steward-mail' || cos.door.brokenAt !== 'sim-blind' || !cos.door.why?.includes('unsupported-kind mail-queue.observe')) {
      return simWorldFailure(`tick-only world-runner compatibility was not preserved: ${JSON.stringify({ agent: cos.door.agent, brokenAt: cos.door.brokenAt, why: cos.door.why })}`);
    }

    ctx.recorder.event('land-repair-45909.proof', {
      diagnosis: diagnosis.door.brokenAt,
      unfixed: { verdict: red.receipt?.verdict, exit: doorExitCode(red) },
      fixed: { verdict: green.receipt?.verdict, exit: doorExitCode(green), brokenAt: green.door.brokenAt },
      worldRunnerEdge: cos.door.why,
    });
    return { ok: true };
  },
}];
