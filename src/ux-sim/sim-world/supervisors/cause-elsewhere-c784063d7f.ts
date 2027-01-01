// CAUSE-ELSEWHERE-C784063D7F — the stopped tick retains both requests until their causes can be processed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

const FILE = 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-S11-TICK-STOP-DEPUTY.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-C784063D7F',
  title: 'Stopped tick requests retain recognized causes',
  async run(ctx) {
    const parsed = parseElanSimScene(readFileSync(resolve(import.meta.dir, '../../../..', FILE), 'utf8'), FILE);
    assert.ok(parsed.scene, `scene must parse: ${parsed.errors.join('; ')}`);
    const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    // C1 and U1: both requests enter the real tick path and cause the literal two fleet-goal events.
    const goals = receipt.ticks.flatMap(t => t.events.filter(e => e.kind === 'acted' && e.row === 'fleet-goal' && e.to === 'DSP').map(e => t.tick));
    assert.deepEqual(goals, [3, 3], 'both requests must file fleet goals at tick 3');
    const acknowledgements = receipt.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => ({ to: e.to, detail: e.detail })));
    assert.ok(acknowledgements.some(e => e.to === 'BRD' && e.detail.includes('#1101') && e.detail.includes('fleet-goal cell TC-CAUSE-LANDING-PREGATE-REVIEW-1 filed')), 'request 1101 must be filed');
    assert.ok(acknowledgements.some(e => e.to === 'OP' && e.detail.includes('#1102') && e.detail.includes('fleet-goal cell TC-CAUSE-LANDING-PREGATE-REVIEW-1 filed')), 'request 1102 must be filed');
    // E1: the stopped ticks and separately tracked deputy defect retain their original contract.
    assert.deepEqual(receipt.ticks.map(t => t.woke), [false, false, true], 'two stopped ticks precede recovery');
    assert.equal(receipt.expect[0]?.pass, true, 'no action during first stopped tick');
    assert.equal(receipt.knownDefect?.cell, 'OWNER-LIVENESS-GATE', 'deputy defect remains explicitly tracked');
    assert.equal(receipt.verdict, 'known-defect', 'only the existing deputy defect remains');
    ctx.recorder.event('stopped-tick-requests', { goals, verdict: receipt.verdict });
    return { ok: true };
  },
}];
