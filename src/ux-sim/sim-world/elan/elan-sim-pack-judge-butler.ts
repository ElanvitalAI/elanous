import { readFileSync } from 'node:fs';
import { exitCodeOf, registeredScenes, runElanSimFile, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const agent = 'judge-butler';
const scenes = ['JUDGE-BUTLER-LANDED', 'JUDGE-BUTLER-QUIET', 'JUDGE-BUTLER-UNOWNED-HOLD'];

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-JUDGE-BUTLER',
  title: 'Judge Butler signs, requests evidence and assigns HOLD ownership through its real tick',
  async run(ctx) {
    const files = registeredScenes(agent);
    const results = await Promise.all(files.map(file => runElanSimFile(file, agent)));
    if (exitCodeOf(results) !== 0 || JSON.stringify(results.map(r => r.receipt?.scene)) !== JSON.stringify(scenes)) {
      return simWorldFailure(JSON.stringify(results.map(r => r.errors.length ? r.errors : r.receipt?.reason ?? r.receipt?.expect)));
    }
    for (const result of results) {
      const replay = await runElanSimFile(result.file, agent);
      if (JSON.stringify(replay.receipt) !== JSON.stringify(result.receipt)) {
        return simWorldFailure(`receipt drift: ${result.receipt?.scene}`);
      }
      ctx.recorder.event('judge-butler.scene', { scene: result.receipt!.scene, digest: result.receipt!.digest });
    }
    const landed = results[0]!;
    const actions = landed.receipt!.ticks.flatMap(tick => tick.actions);
    if (!actions.some(a => a.row === 'landed-receipt-green' && a.line === 'SIM-RECEIPT')
      || !actions.some(a => a.row === 'landed-no-receipt-evidence' && a.line === 'SIM-MISSING')) {
      return simWorldFailure('sign and request must target their respective landed cells');
    }

    const text = readFileSync(landed.file, 'utf8');
    const { scene } = parseElanSimScene(text);
    if (!scene) return simWorldFailure('landed scene did not parse');
    const wrong = { ...scene, expect: scene.expect.map(e => e.row === 'landed-receipt-green' ? { ...e, count: 2 } : e) };
    const receipt = await runElanSimScene(wrong);
    if (exitCodeOf([{ ...landed, receipt }]) !== 1 || receipt.totals.expectFail !== 1) {
      return simWorldFailure('one wrong expectation must return rc 1');
    }
    // Remove the missing-receipt cell's command. The resulting owner/board return
    // has no behavior row, even though the original two positive assertions still match.
    const missing = parseElanSimScene(text.replace("'Focused tests passed (bun test src/sample.test.ts)'", 'Focused tests passed')).scene;
    if (!missing) return simWorldFailure('missing-command edge did not parse');
    const undecided = await runElanSimScene({ ...missing, expect: missing.expect.filter(e => e.kind !== 'mail') });
    if (exitCodeOf([{ ...landed, receipt: undecided }]) !== 1 || undecided.totals.expectFail !== 0
      || !undecided.reason?.startsWith('미정 — evidence-command-missing:')) {
      return simWorldFailure('a missing behavior row must report 미정 and fail');
    }
    ctx.recorder.event('judge-butler.edges', { missingRow: '미정', wrongCountRc: 1 });
    return { ok: true };
  },
}];
