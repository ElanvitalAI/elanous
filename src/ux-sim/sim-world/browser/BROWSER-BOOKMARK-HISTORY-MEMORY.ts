import { Command } from 'commander';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(join(import.meta.dir, '../../worlds/packs/browser/BROWSER-BOOKMARK-HISTORY-MEMORY.yaml'), 'utf8')).fixtures as { firstTask: string; secondTask: string; missingTask: string; firstSite: string; secondSite: string };

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'BROWSER-BOOKMARK-HISTORY-MEMORY',
  title: 'Recall task-labelled browser visits from this device',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'device');
    let returnedUrl = '';
    const remote = async () => ({ ok: true, url: returnedUrl });
    async function cli(args: string[], historyRoot = root) {
      const lines: string[] = [];
      let code = 0;
      const program = new Command().exitOverride();
      registerBrowserAnnotateCommand(program, { historyRoot, remote, out: { log: s => lines.push(s) }, exit: n => { code = n; } });
      await program.parseAsync(['browser', ...args], { from: 'user' });
      return { code, value: JSON.parse(lines.join('\n')) };
    }
    async function visit(task: string, site: string) {
      returnedUrl = site;
      return cli(['open', '--host', 'synthetic', '--args', JSON.stringify({ url: site }), '--task', task, '--json']);
    }
    const first = await visit(fixture.firstTask, fixture.firstSite);
    const second = await visit(fixture.secondTask, fixture.secondSite);
    if (first.code || second.code || !first.value.memory?.ok || !second.value.memory?.ok)
      return { ok: false, diff: 'Synthetic visits were not recorded on the device' };
    const recalled = await cli(['recall', fixture.firstTask, '--json']);
    const missing = await cli(['recall', fixture.missingTask, '--json']);
    const otherDevice = await cli(['recall', fixture.firstTask, '--json'], join(ctx.universeRoot, 'other-device'));
    if (recalled.code || recalled.value.visits?.length !== 1 || recalled.value.visits[0].task !== fixture.firstTask || recalled.value.visits[0].site !== fixture.firstSite)
      return { ok: false, diff: `Expected exactly one matching site for the first task: ${JSON.stringify(recalled.value)}` };
    if (missing.code || missing.value.visits?.length !== 0 || otherDevice.code || otherDevice.value.visits?.length !== 0)
      return { ok: false, diff: `Expected zero matches for missing task and other device: ${JSON.stringify({ missing: missing.value, otherDevice: otherDevice.value })}` };
    ctx.recorder.event('browser.task-recall', { matches: 1, missing: 0, otherDevice: 0 });
    return { ok: true };
  },
}];
