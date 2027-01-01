// The original TC scene through the shipped elan-sim entry, without rewriting its mail.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { causeOf, mailPolicy } from '../../../kit/elan-organ/coordinator-mail.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-7CC874F68C',
  title: 'Request mail cause files its fleet goal',
  async run(ctx) {
    const path = resolve(import.meta.dir, '../../elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml');
    const parsed = parseElanSimScene(readFileSync(path, 'utf8'), path);
    assert.ok(parsed.scene, parsed.errors.join('; '));
    const request = parsed.scene.ticks[0]?.mail?.find(m => m.id === 2);
    assert.ok(request, 'BRD request must be present');
    assert.deepEqual(request.refs, ['incident:landing-audit-door:pregate-head:review-must-open']);
    assert.equal(causeOf(request, mailPolicy())?.id, 'LANDING-PREGATE-REVIEW');
    const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
    const events = receipt.ticks.flatMap(t => t.events);
    const goals = events.filter(e => e.tick === 1 && e.kind === 'acted' && e.row === 'fleet-goal' && e.to === 'DSP');
    assert.equal(goals.length, 1, 'one fleet goal from the first tick');
    assert.equal(goals[0]?.detail, 'cell door → TC-CAUSE-LANDING-PREGATE-REVIEW-1 Restore the landing audit pregate review door');
    assert.ok(events.some(e => e.tick === 1 && e.kind === 'mail' && e.to === 'BRD' && e.detail.includes('#2 → 위임: fleet-goal cell TC-CAUSE-LANDING-PREGATE-REVIEW-1 filed')), 'request receives its goal filing receipt');
    assert.equal(receipt.verdict, 'pass', 'all original scene expectations still pass');
    assert.equal(receipt.expect.length, 7, 'original expectation rows remain present');
    assert.ok(receipt.expect.every(e => e.pass), 'every original expectation passes');
    ctx.recorder.event('mail-to-goal', { cause: 'LANDING-PREGATE-REVIEW', goal: goals[0]?.detail, verdict: receipt.verdict });
    return { ok: true };
  },
}];