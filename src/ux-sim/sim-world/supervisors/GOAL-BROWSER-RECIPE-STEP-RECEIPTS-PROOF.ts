import { readFileSync } from 'node:fs';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { BrowserActionError, clickAction, screenshotAction, typeAction } from '../../../browser-shared/browser-agent-actions.js';
import { recordDrawerAgentAction } from '../../../../apps/desktop/src/browser-world-drawer-agent-receipts.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic CDP events enter the production action and desktop receipt paths.
// No process creation: setsid, double-fork, sync-busy, reaper, Windows and inherited-fd are n/a.
export const simWorldScenarios: readonly SimWorldScenario[] = ['happy', 'stale-target', 'empty-frame'].map(edge => ({
  id: edge === 'happy' ? 'GOAL-BROWSER-RECIPE-STEP-RECEIPTS-PROOF' : `BROWSER-RECIPE-STEP-RECEIPTS-${edge}`,
  title: `Browser receipt artifacts: ${edge}`,
  async run({ universeRoot, recorder }) {
    const bridge = new WorldBridge({
      policy: parseWorldPolicy(), configDir: universeRoot, home: universeRoot, surface: 'desktop',
      ports: {
        listTools: async () => [],
        callTool: async () => { throw new Error('Unexpected tool'); },
        runCli: async () => { throw new Error('Unexpected CLI'); },
        runLocal: async () => { throw new Error('Unexpected process'); },
      },
    });
    const errors: string[] = [];
    const args = { runId: 'recipe-proof', actorId: 'recipe-actor', selector: '#next', text: 'PRIVATE-TYPED-VALUE' };
    const click = await clickAction(async method => method === 'Runtime.evaluate'
      ? { result: { value: { x: 100, y: 50, w: 80, h: 20, tag: 'a', kind: 'navigation', type: '', editable: false } } }
      : {}, args, { actionTimeoutMs: 1000 });
    recordDrawerAgentAction(bridge, line => errors.push(line), 'click', args, { ok: true, result: click }, 0);
    // The transport's frame bytes are pinned independently of the receipt implementation.
    const screenshot = await screenshotAction(async () => ({ data: 'YWJj' }));
    recordDrawerAgentAction(bridge, line => errors.push(line), 'screenshot', args, { ok: true, result: screenshot }, 0);
    const typed = await typeAction(async (method, params) => method === 'Runtime.evaluate'
      && String(params?.expression).includes('scrollIntoView')
      ? { result: { value: { x: 12, y: 24, w: 80, h: 20, tag: 'input', type: 'text', editable: true, same: true } } }
      : { result: { value: true } }, args, { actionTimeoutMs: 1000, preview: async () => true });
    recordDrawerAgentAction(bridge, line => errors.push(line), 'type', args, { ok: true, result: typed }, 0);
    recordDrawerAgentAction(bridge, line => errors.push(line), 'click', args, {
      ok: false, code: 'refused', error: 'Action refused',
    }, 0);
    let edgeObserved = edge === 'happy';
    if (edge !== 'happy') {
      let inputs = 0;
      try {
        if (edge === 'empty-frame') {
          await screenshotAction(async () => ({ data: '' }));
        } else {
          await typeAction(async (method, params) => {
            if (method.startsWith('Input.')) inputs++;
            return method === 'Runtime.evaluate' && String(params?.expression).includes('scrollIntoView')
              ? { result: { value: { x: 12, y: 24, w: 80, h: 20, tag: 'input', type: 'text', editable: true, same: false } } }
              : { result: { value: true } };
          }, args, { actionTimeoutMs: 1000, preview: async () => true });
        }
      } catch (error) {
        if (!(error instanceof BrowserActionError)) throw error;
        edgeObserved = inputs === 0 && error.code === (edge === 'empty-frame' ? 'eval-error' : 'refused');
        recordDrawerAgentAction(bridge, line => errors.push(line), edge === 'empty-frame' ? 'screenshot' : 'type', args,
          { ok: false, code: error.code, error: error.message }, 0);
      }
      // Recovery must still capture a new, independently correlated frame after the failed step.
      const recovered = await screenshotAction(async () => ({ data: 'YWJj' }));
      recordDrawerAgentAction(bridge, line => errors.push(line), 'screenshot', args, { ok: true, result: recovered }, 0);
    }
    const steps = bridge.ledger.list({ run: args.runId }).reverse();
    const traces = steps.map(step => JSON.parse(readFileSync(step.cursorTrace!, 'utf8')));
    const checks = {
      edge: edgeObserved && (edge === 'happy' || (
        steps[4]?.status === (edge === 'empty-frame' ? 'failed' : 'refused')
        && steps[4]?.frameHash === null && steps[4]?.shot === undefined
        && traces[4]?.points.length === 0 && traces[5]?.points.length === 0
        && steps[5]?.status === 'ok' && steps[5]?.frameHash === steps[1]?.frameHash
        && steps[5]?.shot !== steps[1]?.shot && steps[5]?.cursorTrace !== steps[1]?.cursorTrace)),
      rows: steps.length === (edge === 'happy' ? 4 : 6) && errors.length === 0 && steps.every(step => step.actorId === args.actorId),
      frame: steps[1]?.frameHash === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
        && readFileSync(steps[1]!.shot!, 'utf8') === 'abc',
      absentFrame: steps[0]?.frameHash === null && steps[3]?.frameHash === null,
      trajectory: JSON.stringify(traces.slice(0, 4).map(trace => trace.points)) === '[[{"x":100,"y":50}],[],[{"x":12,"y":24}],[]]',
      correlation: traces.every((trace, i) => trace.receipt === steps[i]?.id && trace.run === args.runId && trace.at === steps[i]?.at),
      refused: steps[3]?.status === 'refused',
      valueZero: !JSON.stringify({ steps, traces }).includes(args.text),
    };
    recorder.event('browser-recipe-artifacts', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(checks) };
  },
}));
