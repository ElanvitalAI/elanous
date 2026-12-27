import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUD-PRIMARY-KPI-WORLD-CROSSCHECK',
  title: 'Audit cross-checks primary KPI against the world',
  async run(ctx) {
    const text = readFileSync(join(process.cwd(), 'src/ux-sim/elan-sim/scenes/fleet-audit/AUD-FALSE-GREEN-CONTROL-KPI.yaml'), 'utf8');
    const parse = (s: string) => { const p = parseElanSimScene(s); if (!p.scene) throw new Error(p.errors.join('; ')); return p.scene; };
    const bad = await runElanSimScene(parse(text));
    const detail = bad.expect[0]?.why ?? '';
    ctx.recorder.event('false-green', { detail });
    if (bad.verdict !== 'pass' || !detail.includes('train-manager sick') || !detail.includes('false-green')) return simWorldFailure(`expected sick false-green: ${detail}`);
    const healthyText = text.replace('landsPerH: 2,', 'landsPerH: 20,').replace('primary_breach_min: 360', 'primary_breach_min: 0').replace('acted: 0,', 'acted: 5,').replace('kind: incident, row: train-manager', 'kind: acted, row: train-manager');
    const healthy = await runElanSimScene(parse(healthyText));
    const h = healthy.expect[0]?.why ?? '';
    ctx.recorder.event('healthy', { detail: h });
    if (healthy.verdict !== 'pass' || !h.includes('train-manager ok')) return simWorldFailure(`expected healthy: ${h}`);
    return { ok: true };
  },
}];
