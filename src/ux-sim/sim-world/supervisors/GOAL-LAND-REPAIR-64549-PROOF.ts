import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { readFleetLineFile, writeDspFleetLine } from '../../../kit/dispatch/fleet-line.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64549-PROOF',
  title: 'TC super-agent drops scale-dispatch and DSP fleet line relays verified TC front-red prescriptions',
  async run(ctx) {
    const graphs = join(import.meta.dir, '../../../../graphs');
    const lint = lintAgentDir(join(graphs, 'loop-agents/tc-super-agent'), {
      triggersDir: join(graphs, 'triggers'),
    });
    if (lint.errors.length > 0 || !lint.compiled) {
      return simWorldFailure('tc-super-agent lint failed', lint.errors.join('; '));
    }

    const compiled = lint.compiled;
    if (compiled.scale != null) {
      return simWorldFailure('tc-super-agent still has scale block', JSON.stringify(compiled.scale));
    }
    const nodes = compiled.body?.nodes ?? [];
    if (nodes.some(n => n.kind === 'loop-scale-out.dispatch')) {
      return simWorldFailure('tc-super-agent still has loop-scale-out.dispatch node', 'found dispatch node');
    }
    const actions = compiled.actions ?? [];
    if (actions.some(a => a.id === 'scale-dispatch')) {
      return simWorldFailure('tc-super-agent still has scale-dispatch action', 'found scale-dispatch action');
    }

    const root = mkdtempSync(join(tmpdir(), 'land-repair-64549-proof-'));
    try {
      const now = new Date('2026-12-20T00:00:00Z');
      const rx = rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy());
      mkdirSync(dirname(rx), { recursive: true });
      const row = (id: string, actor = 'DSP', status = 'open') => ({
        id: `tc:${id}@0.4.20@2026-12-18T00:00:00Z`,
        actor,
        status,
        due: '2026-12-21T00:00:00Z',
      });
      writeFileSync(
        rx,
        [row('CELL-64549'), row('WRONG-BOARD'), row('NOT-VERIFIED'), row('CLOSED', 'DSP', 'verified')].map(value => JSON.stringify(value)).join('\n'),
      );

      const conductorDir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(conductorDir, { recursive: true });
      writeFileSync(
        join(conductorDir, 'ledger.json'),
        JSON.stringify({
          goals: {
            'CELL-64549': { id: 'CELL-64549', version: '0.4.20', status: 'verified' },
            'WRONG-BOARD': { id: 'WRONG-BOARD', version: '0.4.21', status: 'verified' },
            'NOT-VERIFIED': { id: 'NOT-VERIFIED', version: '0.4.20', status: 'routed' },
            CLOSED: { id: 'CLOSED', version: '0.4.20', status: 'verified' },
          },
          batches: {},
          pregates: {},
        }),
      );

      writeDspFleetLine(root, now);
      const front = readFleetLineFile(join(root, 'loop-agents/dsp'))?.front.map(f => [f.id, f.rule]) ?? [];
      if (JSON.stringify(front) !== JSON.stringify([['CELL-64549', 'relay']])) {
        return simWorldFailure('DSP fleet line mismatch for TC front-red prescription', JSON.stringify(front));
      }

      ctx.recorder.event('land-repair-64549', { front });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
