import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { signRecipeBody } from '../../../browser-shared/recipe-signing.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { Revision } from '../../../cli/browser-demo.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50357',
  title: 'A lost fleet host does not strand queued sheet rows',
  async run({ universeRoot, seed, recorder }) {
    const root = join(universeRoot, `fleet-repair-${seed}`);
    const dir = join(root, 'recipes', 'web');
    mkdirSync(dir, { recursive: true });
    const key = 'scene-key';
    const body: Revision = { schema: 'recipe@1', kind: 'web', name: 'portal', source: 'person', origin: 'https://portal.example', revision: 1,
      steps: [{ verb: 'type', target: 'name' }] };
    writeFileSync(join(dir, 'portal.json'), JSON.stringify([{ body, sig: signRecipeBody(body, key) }]));
    const run = async (loss: boolean) => {
      const completed: string[] = [];
      let status = 0, output = '';
      const program = new Command();
      registerBrowserAnnotateCommand(program, {
        demo: { root, signingKey: key, bindings: () => ['one', 'two', 'three', 'four'].map(name => ({ name })),
          fleetHosts: () => ['lost', 'healthy'],
          sendHost: async (host, tool, args) => {
            if (loss && host === 'lost') throw new Error('host lost');
            if (tool === 'desktop_browser_state') return { ok: true, webDemoSupported: true, url: body.origin, loading: false };
            if (tool === 'desktop_browser_type') { completed.push(`${host}:${args.text}`); return { ok: true, into: args.selector, url: body.origin }; }
            throw new Error(`unexpected ${tool}`);
          } },
        out: { log: line => { output = line; } }, exit: code => { status = code; },
      });
      await program.parseAsync(['browser', 'demo', 'repeat', 'portal', '--sheet', '--fleet'], { from: 'user' });
      const file = join(dir, 'portal.runs.jsonl');
      const receipts = existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
      return { status, output, completed, receipts };
    };
    const lost = await run(true);
    // A separate recipe name is unnecessary: the second run has its own batch ID.
    const before = lost.receipts.length;
    const ordinary = await run(false);
    const normal = ordinary.receipts.slice(before);
    const lossOk = lost.status === 1 && lost.receipts.length === 4 && lost.receipts.filter(r => r.status === 'failed' && r.host === 'lost').length === 1 &&
      lost.receipts.filter(r => r.status === 'ok' && r.host === 'healthy').length === 3 &&
      JSON.stringify(lost.completed) === JSON.stringify(['healthy:two', 'healthy:three', 'healthy:four']) &&
      new Set(lost.receipts.map(r => r.runId.split(':')[0])).size === 1 && new Set(lost.receipts.map(r => r.row)).size === 4;
    const normalOk = ordinary.status === 0 && normal.length === 4 && normal.every(r => r.status === 'ok') && ordinary.completed.length === 4;
    const failures: string[] = [];
    const observed = `expected exit 1, 1 failed and 3 healthy completions, 4 receipts; observed exit ${lost.status}, ${lost.receipts.filter(r => r.status === 'failed').length} failed, ${lost.completed.length} healthy completions, ${lost.receipts.length} receipts`;
    if (!lossOk) failures.push(`C1: ${observed}`, `U1: CLI ${observed}`);
    if (!lossOk || !normalOk) failures.push(`E1: loss ${observed}; ordinary expected exit 0 and 4 successful receipts, observed exit ${ordinary.status} and ${normal.length} receipts`);
    recorder.event('browser.fleet-repair', { lost, ordinary: { ...ordinary, receipts: normal } });
    return failures.length ? simWorldFailure(failures.join('\u2028'), JSON.stringify({ lost, ordinary })) : { ok: true };
  },
}];
