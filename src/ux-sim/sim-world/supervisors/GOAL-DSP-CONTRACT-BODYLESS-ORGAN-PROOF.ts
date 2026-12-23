import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { cardsRoot } from '../../../loop-agent/card.js';
import { AGENT_FILE, lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DSP-CONTRACT-BODYLESS-ORGAN-PROOF',
  title: 'DSP rejects a contract decision without an executable body',
  async run({ universeRoot, recorder }) {
    const dir = join(universeRoot, 'dsp');
    cpSync(join(cardsRoot(), 'dsp'), dir, { recursive: true });
    const file = join(dir, AGENT_FILE);
    const load = (phase: string) => {
      const result = lintAgentDir(dir, { overlayPath: false });
      recorder.event('dsp.contract.load', { phase, compiled: !!result.compiled, errors: result.errors });
      return result;
    };

    const ghost = 'spawn-hand-execution';
    const shipped = load('shipped');
    const offered = Object.values(shipped.compiled?.elan?.contract?.organs ?? {}).flat();
    if (!shipped.ok || !offered.includes('spawn-hand') || offered.includes(ghost))
      return simWorldFailure(`Unexpected DSP decisions: ${offered.join(', ')} · ${shipped.errors.join(', ')}`);

    // Control: the same right and plan are legal until a KPI offers the missing handler.
    const doc = parse(readFileSync(file, 'utf8'));
    const spawn = doc.actions.find((a: { id: string }) => a.id === 'spawn-hand');
    if (!spawn) return simWorldFailure('Missing spawn-hand plan');
    doc.card.actions.push(ghost);
    doc.actions.push({ ...spawn, id: ghost, default: false });
    writeFileSync(file, stringify(doc));
    const control = load('right-and-plan');
    if (!control.ok || !control.compiled) return simWorldFailure(control.errors.join(', '));

    doc.elan.contract.organs.working_hands_ratio.push(ghost);
    writeFileSync(file, stringify(doc));
    const refused = load('bodyless-organ');
    if (refused.ok || refused.compiled !== null) return simWorldFailure(`DSP compiled ${ghost} without a handler`);
    const [error, ...others] = refused.errors;
    if (others.length || !error?.includes(`contract-bodyless-organ: dsp.${ghost}`) || !error.includes('working_hands_ratio'))
      return simWorldFailure(`Wrong refusal: ${refused.errors.join(', ')}`);
    return { ok: true };
  },
}];
