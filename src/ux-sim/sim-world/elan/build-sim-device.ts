import { isDeepStrictEqual } from 'node:util';
import { type ElanSimReceipt } from '../../elan-sim/run.js';
import { type ElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldDeviceDef } from '../types.js';
// Exercise the shipped tables through the same lint and tick path as eln sim elan.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { behaviorConfig, lintBehavior } from '../../elan-sim/behavior.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { packOutcome } from '../../elan-sim/pack.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { createFakeClock, createSimWorld } from '../../../graph-v2/play/sim-world.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';

const behaviorScenario: SimWorldScenario = {
  id: 'ELAN-BUILD-SIM-DEVICE',
  title: 'HQ behavior tables drive Elan simulation',
  async run(ctx) {
    const cases = [
      ['brd', 'BRD-KPI-OK-QUIET.yaml', 'kpi-ok-quiet'],
      ['dsp', 'DSP-READY.yaml', 'idle-ready-acts'],
      ['train-manager', 'quiet.yaml', 'lane-empty-quiet'],
    ] as const;
    for (const [agent, name, row] of cases) {
      const dir = join(REPO_ROOT, 'graphs/loop-agents', agent);
      const config = behaviorConfig(dir);
      if (!config || !config.scenes.includes(join(dir, name)) || !lintBehavior(readFileSync(config.behavior, 'utf8'), agent).has(row)) {
        return simWorldFailure(agent, 'Expected a registered scene and lint-clean behavior row');
      }
      const parsed = parseElanSimScene(readFileSync(join(dir, name), 'utf8'), name);
      if (!parsed.scene || !parsed.scene.expect.some(e => e.kind === 'behavior' && e.row === row)) {
        return simWorldFailure(agent, 'Scene must reference its behavior row');
      }
      const receipt = await runElanSimScene(parsed.scene, { universeRoot: ctx.universeRoot });
      if (receipt.verdict !== 'pass' || receipt.lint?.ok !== true || !receipt.expect.some(e => e.expect.row === row && e.pass)) {
        return simWorldFailure(JSON.stringify(receipt), 'Real tick must satisfy the referenced row');
      }
      const unknown = await runElanSimScene({ ...parsed.scene, expect: [{ tick: 1, kind: 'behavior', row: 'unlisted-row' }] }, { universeRoot: ctx.universeRoot });
      if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) {
        return simWorldFailure(agent, 'An unlisted row must be unresolved, not a pass');
      }
      ctx.recorder.event('behavior-table', { agent, row, verdict: receipt.verdict });
    }
    // An unsupported executor is a distinct outcome, never a passing pack row.
    const unsupportedScene = parseElanSimScene('schema: elan-sim-scene@1\nid: DSP-PLAIN\nagent: dsp\nstart: "2026-12-12T00:00:00Z"\nticks: [{}]\nexpect: [{ kind: acted }]\n');
    if (!unsupportedScene.scene) return simWorldFailure('DSP-PLAIN', 'Unsupported fixture must parse');
    const unsupported = await runElanSimScene(unsupportedScene.scene, { universeRoot: ctx.universeRoot });
    const outcome = packOutcome(unsupported);
    if (unsupported.verdict !== 'unsupported' || outcome.ok || outcome.reason !== 'elan-sim unsupported') {
      return simWorldFailure(JSON.stringify({ verdict: unsupported.verdict, outcome }), 'Unsupported must not pass');
    }
    const policy = loadWeavePlayPolicy();
    const world = createSimWorld({ stateRoot: ctx.universeRoot, set: { name: 'default' }, policy, clock: createFakeClock(policy.sim.defaultClock), contracts: [] });
    for (const name of ['elan-unit', 'organ-unit']) {
      const result = await world.deps.inProcessHandlers![name]!({ graphId: name, runId: name, nodeId: name, input: {}, outputs: {} });
      if (result.ok !== false || result.outcome !== 'failed') return simWorldFailure(name, 'Unconnected preview must fail, not claim success');
    }
    return { ok: true };
  },
};

export interface ElanSimDevice {
  run(scene: ElanSimScene): Promise<ElanSimReceipt>;
}

export const simWorldDevices: readonly SimWorldDeviceDef<ElanSimDevice>[] = [{
  id: 'elan',
  title: 'Isolated Elan scene execution',
  create: ctx => ({ run: scene => runElanSimScene(scene, { universeRoot: ctx.universeRoot }) }),
}];

const rightsTurnScenario: SimWorldScenario = {
  id: 'ELAN-RIGHTS-TURN-SIM-DEVICE',
  title: 'Run a rights-turn scene through the isolated Elan device',
  devices: ['elan'],
  async run(ctx) {
    const text = readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'utf8');
    const parsed = parseElanSimScene(text);
    if (!parsed.scene) return { ok: false, reason: 'scene-invalid', diff: parsed.errors.join('; ') };
    const receipt = await ctx.device<ElanSimDevice>('elan').run(parsed.scene);
    const actual = {
      verdict: receipt.verdict,
      kind: receipt.kind,
      kpi: receipt.ticks[0]?.kpi,
      actions: receipt.ticks[0]?.actions.map(action => action.row),
      mail: receipt.ticks[0]?.events.filter(event => event.kind === 'mail').map(event => event.to),
    };
    ctx.recorder.event('elan-device.receipt', actual);
    const expected = { verdict: 'pass', kind: 'rights-turn.observe',
      kpi: { name: 'ready_to_claim_per_hour', value: 11, ok: false }, actions: ['ask-dsp'], mail: ['DSP'] };
    return isDeepStrictEqual(actual, expected)
      ? { ok: true }
      : { ok: false, reason: 'elan-device-verdict', diff: JSON.stringify(actual) };
  },
};

const organMailScenario: SimWorldScenario = {
  id: 'ELAN-ORGAN-MAIL-SIM-DEVICE',
  title: 'Run an organ mail scene through the isolated Elan device',
  devices: ['elan'],
  async run(ctx) {
    const name = 'TC-MAIL-TO-GOAL.yaml';
    const parsed = parseElanSimScene(readFileSync(join(REPO_ROOT, 'src/ux-sim/elan-sim/scenes/tc-super-agent', name), 'utf8'), name);
    if (!parsed.scene) return simWorldFailure(parsed.errors.join('; '), 'Organ scene must parse');
    const device = ctx.device<ElanSimDevice>('elan');
    const unreferenced = { ...parsed.scene, ticks: parsed.scene.ticks.map(t => ({ ...t, mail: t.mail?.map(({ refs: _refs, ...m }) => m) })) };
    const unknown = await device.run(unreferenced);
    if (unknown.verdict !== 'fail' || unknown.ticks.some(t => t.events.some(e => e.row === 'fleet-goal'))) {
      return simWorldFailure(JSON.stringify(unknown), 'Unreferenced requests must not invent a fleet goal');
    }
    const scene = { ...parsed.scene, ticks: parsed.scene.ticks.map(t => ({ ...t, mail: t.mail?.map(m =>
      [2, 4, 5, 6].includes(m.id) ? { ...m, refs: ['incident:landing-audit-door:pregate-head:review-must-open'] } : m) })) };
    const receipt = await device.run(scene);
    const mail = receipt.ticks.flatMap(t => t.events.filter(e => e.kind === 'mail').map(e => `${t.tick}:${e.to}`));
    if (receipt.kind !== 'elan-organ.observe' || receipt.verdict !== 'pass'
      || !isDeepStrictEqual(mail, ['1:BRD', '2:GATE-DESK', '3:GATE-DESK'])) {
      return simWorldFailure(JSON.stringify({ kind: receipt.kind, verdict: receipt.verdict, mail }), 'Organ mail scene must satisfy its expectations');
    }
    ctx.recorder.event('elan-organ.receipt', { verdict: receipt.verdict, mail });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [behaviorScenario, rightsTurnScenario, organMailScenario];
