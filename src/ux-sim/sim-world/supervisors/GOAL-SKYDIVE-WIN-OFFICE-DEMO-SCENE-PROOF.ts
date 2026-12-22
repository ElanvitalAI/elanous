import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { officeDemoPolicy, renderOfficeDemo, runOfficeDemo } from '../../../rtcu/office-demo.js';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-SKYDIVE-WIN-OFFICE-DEMO-SCENE-PROOF', 'happy'],
  ['SKYDIVE-OFFICE-HOST-LOSS', 'loss'],
  ['SKYDIVE-OFFICE-UAC', 'uac'],
  ['SKYDIVE-OFFICE-STOP-LATCH', 'stop'],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, fault]) => ({
  id, title: `Three office PCs: ${fault}`,
  async run(ctx) {
    const p = officeDemoPolicy();
    const members = Array.from({ length: p.memberCount }, () => ({
      id: `sim-${randomUUID()}`, ready: true, tags: p.selector.split(' '),
    }));
    const target = members[ctx.seed % members.length]!.id;
    const prepared = new Set<string>(), verified = new Set<string>();
    let active = 0, peak = 0, clock = 0;
    const card = await runOfficeDemo(p.request, members, {
      async gate(m) {
        return { stopped: fault === 'stop' && m.id === target && prepared.has(m.id),
          supervisor: 'allow', secureDesktop: fault === 'uac' && m.id === target };
      },
      async prepare(m) {
        peak = Math.max(peak, ++active);
        await Promise.resolve();
        active--;
        if (fault === 'loss' && m.id === target) throw Error('synthetic host loss');
        prepared.add(m.id);
      },
      async verify(m) {
        assert(prepared.has(m.id), 'Screen verification must follow the API step');
        verified.add(m.id);
        return { verified: true, frame: `screen-ledger:${m.id}/first-screen` };
      },
    }, (event, data) => ctx.recorder.event(event, data), () => clock++ * 1000);
    assert.equal(peak, fault === 'uac' ? 2 : 3, 'Members must overlap');
    assert.equal(card.kpi.endToEndSeconds, 1);
    assert.equal(card.kpi.pcsSucceeded, fault === 'happy' ? 3 : 2);
    assert.equal(card.kpi.humanTouches, 0); // A blocked UAC is a request, not a completed touch.
    assert.equal(card.kpi.humanTouchesRequired, fault === 'uac' ? 1 : 0);
    assert.equal(card.status, fault === 'happy' ? 'pass' : fault === 'uac' ? 'needs-human' : 'fail');
    assert.equal(verified.has(target), fault === 'happy');
    assert.equal(card.rows.find(r => r.target === target)?.result,
      fault === 'happy' ? 'pass' : fault === 'uac' ? 'needs-human' : fault === 'stop' ? 'stopped' : 'fail');
    const rendered = renderOfficeDemo(card);
    assert(rendered.includes(`${card.kpi.pcsSucceeded}/3 PCs succeeded`));
    writeFileSync(join(ctx.universeRoot, 'office-card.txt'), 'SIMULATED MEMBERS\n' + rendered);
    writeFileSync(join(ctx.universeRoot, 'office-card.json'), JSON.stringify({ ...card, mode: 'simulation' }));
    ctx.recorder.event('office.capture', { mode: 'simulation', panels: card.rows, rendered });
    return { ok: true };
  },
}));
