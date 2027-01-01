import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

// 칸: ELAN-SIM-ASSET-ABSORB · SCENE-AUTHOR-21370CA2BA1AD1838E52B7AF
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ASSET-ABSORB',
  title: 'Absorbed Elan scenes use real ticks and retained assets have reasons',
  async run(ctx) {
    const readScene = (path: string) => {
      const parsed = parseElanSimScene(readFileSync(join(REPO_ROOT, path), 'utf8'), path);
      if (!parsed.scene) throw new Error(parsed.errors.join('; '));
      return parsed.scene;
    };
    const brd = readScene('src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml');
    const receipt = await runElanSimScene(brd, { universeRoot: ctx.universeRoot });
    const actual = {
      verdict: receipt.verdict,
      kind: receipt.kind,
      kpi: receipt.ticks[0]?.kpi,
      actions: receipt.ticks[0]?.actions.map(a => a.row),
      mail: receipt.ticks[0]?.events.filter(e => e.kind === 'mail').map(e => e.to),
    };
    ctx.recorder.event('asset-absorb.brd', actual);
    if (!isDeepStrictEqual(actual, { verdict: 'pass', kind: 'rights-turn.observe',
      kpi: { name: 'ready_to_claim_per_hour', value: 11, ok: false }, actions: ['ask-dsp'], mail: ['DSP'] })) {
      return { ok: false, reason: 'BRD absorbed verdict differs', diff: JSON.stringify(actual) };
    }
    const disabled = await runElanSimScene(brd, { universeRoot: ctx.universeRoot, agentPatch: { rights_turn: { breach: null } } });
    ctx.recorder.event('asset-absorb.disabled', { verdict: disabled.verdict });
    if (disabled.verdict !== 'fail') return { ok: false, reason: 'disabling mutation was not rejected', diff: disabled.verdict };

    const organ = readScene('src/ux-sim/elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml');
    const unreferenced = { ...organ, ticks: organ.ticks.map(t => ({ ...t, mail: t.mail?.map(({ refs: _refs, ...m }) => m) })) };
    const unknown = await runElanSimScene(unreferenced, { universeRoot: ctx.universeRoot });
    const referenced = { ...organ, ticks: organ.ticks.map(t => ({ ...t, mail: t.mail?.map(m =>
      [2, 4, 5, 6].includes(m.id) ? { ...m, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] } : m) })) };
    const result = await runElanSimScene(referenced, { universeRoot: ctx.universeRoot });
    const organActual = { unknown: unknown.verdict, verdict: result.verdict, kind: result.kind,
      mail: result.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => `${t.tick}:${e.to}`)) };
    ctx.recorder.event('asset-absorb.organ', organActual);
    if (!isDeepStrictEqual(organActual, { unknown: 'fail', verdict: 'pass', kind: 'elan-organ.observe', mail: ['1:BRD', '2:GATE-DESK', '3:GATE-DESK'] })) {
      return { ok: false, reason: 'organ absorbed verdict differs', diff: JSON.stringify(organActual) };
    }
    const ledger = readFileSync(join(REPO_ROOT, 'docs/conductor/ELAN-SIM.md'), 'utf8');
    const retained = ['rights-turn-kind.sim.test.ts', 'dsp-assign-pairing-fail.ts', 'elan-organ-ask-dedupe.sim.test.ts', 'sim-world-supervisors.yaml', 'rtcu-elan-supervisor.ts'];
    for (const asset of retained) {
      const row = ledger.split('\n').find(line => line.startsWith('|') && line.includes(asset) && line.includes('유지 · pinned'));
      if (!row || !row.split('|')[3]?.trim()) return { ok: false, reason: 'retention reason missing', diff: asset };
    }
    if (ledger.includes('ELAN-SIM-ASSET-ABSORB 실행 원장 (부분 · 미완료)')) {
      return { ok: false, reason: 'asset absorption remains incomplete', diff: 'The asset absorption ledger is explicitly partial and incomplete.' };
    }
    return { ok: true };
  },
}];
