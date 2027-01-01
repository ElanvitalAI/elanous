// Pin both the original selected-peer evidence and the delivered standby remainder.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHqReadinessPolicy } from '../../../hq/standby-policy.js';
import { liveReadinessIo } from '../../../hq/standby-readiness-live.js';
import { runReadinessTick } from '../../../hq/standby-readiness.js';
import { simWorldScenarios as original } from './goal-post-land-core-59707-proof.js';
import { simWorldScenarios as remaining } from './post-land-core-59707-rest-remaining.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POST-LAND-CORE-59707-REST-REMAINING-REST-E1',
  title: 'Preserve standby peer evidence and candidate routing (selected standby evidence and remaining standby behavior)',
  async run(ctx) {
    // C1 and U1: the original scene enters live readiness with synthetic foreign
    // and owned evidence, checking literal verdicts and selected-peer records.
    const proof = original.find(s => s.id === 'GOAL-POST-LAND-CORE-59707-PROOF');
    if (!proof) return simWorldFailure('C1-missing', 'Original evidence scene missing');
    const proofResult = await proof.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
    if (!proofResult.ok) return simWorldFailure(`C1: ${proofResult.diff}`, proofResult.reason);

    const root = join(ctx.universeRoot, `peer-evidence-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const now = new Date(2026, 11, 13, 5, 30, 0);
    writeFileSync(join(root, 'LEDGER.tsv'), 'ts\tcmd\tmode\tresult\tseconds\tbytes\tfiles\tdbs_ok\tdetail\n20261213-052900\tt1\tt1\tOK\t1\t1\t1\t1/1\tpeer=first mirror=applied dbs=13/13 lint=0\n');
    writeFileSync(join(root, 'DRILL.tsv'), 'ts\tresult\tpromote_s\treturn_s\tdetail\n20261213-052900\tOK\t1\t1\tstandby=first mirror_age=1m\n');
    const policy = loadHqReadinessPolicy();
    const ssh = (peer: string, script: string) => {
      if (peer === 'first') return { status: 255, stdout: '' };
      if (script.includes('.mirror-applied')) return { status: 0, stdout: `${Math.floor(now.getTime() / 1000) - 60} 20261213-052900\n` };
      return { status: 0, stdout: 'agy✓ claude✓ codex✓|✓|promote --partial\n' };
    };
    const io = liveReadinessIo({ stateRoot: root, ledgerDir: root }, policy, now, { dryRun: true, peers: ['first', 'second'], ssh });
    const tick = runReadinessTick(io, policy, now);
    if (io.peer !== 'second') return simWorldFailure('U1-selected-peer', `expected second, got ${io.peer}`);
    if (tick.readiness.verdict !== 'not-ready' || !tick.readiness.red.includes('무결성') || !tick.readiness.red.includes('연습'))
      return simWorldFailure('C1-peer-evidence', `expected second not-ready without own evidence: ${tick.readiness.line}`);

    const previous = remaining.find(scene => scene.id === 'POST-LAND-CORE-59707-REST-REMAINING');
    if (!previous) return simWorldFailure('E1-missing-remaining', 'The delivered standby routing scenario is missing');
    const result = await previous.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'remaining') });
    if (!result.ok) return simWorldFailure(`E1-remaining: ${result.diff}`, result.reason);

    // E1: the remainder scene independently checks literal standby selection,
    // drill routing and refusal of another standby's ledger evidence.
    const remainder = remaining.find(s => s.id === 'POST-LAND-CORE-59707-REST-REMAINING');
    if (!remainder) return simWorldFailure('E1-missing', 'Remainder scene missing');
    const remainderResult = await remainder.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'remaining') });
    if (!remainderResult.ok) return simWorldFailure(`E1: ${remainderResult.diff}`, remainderResult.reason);

    ctx.recorder.event('preserved-standby', { peer: io.peer, verdict: tick.readiness.verdict, red: tick.readiness.red });
    return { ok: true };
  },
}];
