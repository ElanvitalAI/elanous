import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createAttachApp } from '../../../els/attach-app.js';
import { createSimView, type SimView } from '../../../els/right-views/sim.js';
import { RIGHT_VIEWS } from '../../../els/right-views/index.js';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66655-PROOF',
  title: 'Selected local and remote tabs open the real simulation side panel',
  async run(ctx) {
    const requests: string[] = [];
    const inputs: string[] = [];
    const screens: string[] = [];
    const runs: string[] = [];
    let view: SimView | undefined;
    const remoteTitle = 'BRD';
    const app = createAttachApp({
      request: async (request) => {
        requests.push(request.op);
        return request.op === 'ls'
          ? { exitCode: 0, message: JSON.stringify({ workspaces: [], tabs: [], panes: [
            { address: 'w1/t1/p1', workspace: 'w1', pane: 'p1', title: 'not-the-seat', seat: 'BRD', state: 'idle', cwd: ctx.universeRoot, kind: 'eln' },
          ] }) }
          : { exitCode: 0, message: '' };
      },
      attach: () => ({ input: (text) => { inputs.push(text); }, resize: () => {}, scroll: () => {}, detach: () => {} }),
      write: (text) => { screens.push(text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')); },
      size: () => ({ cols: 160, rows: 24 }),
      cwd: ctx.universeRoot,
      env: {},
      setInterval: () => 0,
      clearInterval: () => {},
      // source: #66655 — polling is replaced by the fake interval above.
      pollMs: 60_000,
      chatCommand: ['elanous'],
      memory: { load: () => ({}), save: () => {} },
      rightViews: RIGHT_VIEWS.map((def) => def.id !== 'sim' ? def : { ...def, create: (deps) => (view = createSimView(deps, {
        workRoot: join(ctx.universeRoot, 'sim'),
        exec: async (args) => {
          const agent = args[args.indexOf('elan') + 1]!;
          const file = args[args.indexOf('--scene') + 1]!;
          runs.push(agent);
          const result = await runElanSimFile(file, agent);
          return { code: result.receipt?.verdict === 'pass' ? 0 : 1, stdout: JSON.stringify([result.receipt ?? { errors: result.errors }]), stderr: '' };
        },
      })) }),
      remote: {
        list: async () => ({ exitCode: 0, message: JSON.stringify({ hosts: [], workspaces: [], tabs: [], panes: [
          { ws: 'w2', tab: 't2', pane: 'p2', title: remoteTitle, cwd: '/x', state: 'idle', host: 'herdr', reach: 'up', address: 'herdr:w2/t2/p2' },
        ] }) }),
        read: async () => ({ exitCode: 0, message: 'REMOTE SCREEN' }),
      },
    });
    const screen = () => screens.at(-1) ?? '';
    try {
      await app.start('p1');
      app.key('\u0002I');
      if (view?.door.state().agent !== 'brd' || !screen().includes('Sim has the keys')) return simWorldFailure('Local seat did not open the sim panel');
      const scenes = readdirSync(join(process.cwd(), 'src/ux-sim/elan-sim/scenes/brd')).filter((file) => file.endsWith('.yaml')).sort();
      const index = scenes.indexOf('BRD-RATE-VS-STOCK.yaml');
      if (index < 0) return simWorldFailure('BRD-RATE-VS-STOCK scene is missing');
      view.door.run('sim.select', { list: 'scenes', index });
      view.door.run('sim.run', {});
      await view.door.settled();
      const result = view.door.values()['run:elan-sim/result'] as { verdict?: { text?: string } } | undefined;
      if (result?.verdict?.text !== 'PASS' || JSON.stringify(runs) !== '["brd"]') return simWorldFailure(`Local sim did not pass: ${JSON.stringify(result)}`);
      const patrol = await runElanSimFile(join(process.cwd(), 'src/ux-sim/elan-sim/scenes/live-patrol/pr-steward-stalled.yaml'), 'live-patrol', { universeRoot: ctx.universeRoot });
      if (patrol.errors.length || patrol.receipt?.verdict !== 'known-defect'
        || patrol.receipt.knownDefect?.cell !== 'ELAN-SWEEP-PR-STEWARD-STALLED'
        || !patrol.receipt.expect[0]?.why.includes('pr-steward: 마지막 틱 2026-12-19T08:30Z · 12.7일 ≥ 3일')) {
        return simWorldFailure(`Main's live-patrol result changed: ${JSON.stringify(patrol)}`);
      }
      app.key('\u0002F');
      if (!screen().includes('Files has the keys')) return simWorldFailure('Files side panel did not remain available');
      // Allow the asynchronous fake remote listing to reach the app before switching workspaces. source: #66655
      await new Promise((resolve) => setTimeout(resolve, 20));
      app.key('\u0002e');
      app.key('\u0002w');
      // Allow the fake remote read to finish before checking the selected remote tab. source: #66655
      await new Promise((resolve) => setTimeout(resolve, 20));
      app.key('\u0002I');
      if (view.door.state().agent !== 'brd' || !screen().includes('Sim has the keys')) return simWorldFailure(`Remote title did not open the sim panel: ${view.door.state().agent}; ${screen().slice(-800)}`);
      if (inputs.length || requests.includes('eln-input')) return simWorldFailure('Opening the sim panel sent input to a pane');
      ctx.recorder.event('attach-sim-proof', { localAgent: 'brd', remoteTitle, verdict: result.verdict.text, runs: runs.length });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Attach simulation proof failed: ${String(error)}`);
    } finally {
      view?.dispose?.();
    }
  },
}];
