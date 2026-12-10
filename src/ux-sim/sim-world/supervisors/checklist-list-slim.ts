import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const repo = resolve(import.meta.dir, '../../../..');
export const script = `
import { Command } from 'commander';
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, setItem } from './src/release-loop/checklist.ts';
import { registerReleaseChecklistReadCommands } from './src/cli/release-checklist-read-cli.ts';
setElanousConfigDir(process.argv[1]);
if (process.argv[2] === 'seed') {
  addItem('0.4.7', { id: 'SIM-SLIM', title: 'Synthetic cell' });
  setItem('0.4.7', 'SIM-SLIM', { status: 'red' }, 'OP');
} else {
  const cli = new Command();
  registerReleaseChecklistReadCommands(cli);
  await cli.parseAsync(['release', 'checklist', 'list', '--json', '--version', '0.4.7', ...(process.argv[2] === 'full' ? ['--history'] : [])], { from: 'user' });
}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-LIST-SLIM',
  title: 'Checklist list opt-in history with an isolated ledger',
  async run(ctx) {
    const call = (mode: string) => spawnSync(process.execPath, ['-e', script, ctx.universeRoot, mode], { cwd: repo, encoding: 'utf8', timeout: 30000 });
    ctx.recorder.event('checklist.list', { version: '0.4.7', synthetic: true });
    const seeded = call('seed');
    if (seeded.status !== 0) return { ok: false, reason: 'seed-failed', diff: seeded.stderr };
    const slimRun = call('slim'); const fullRun = call('full');
    if (slimRun.status !== 0 || fullRun.status !== 0) return { ok: false, reason: 'cli-failed', diff: `${slimRun.stderr} ${fullRun.stderr}` };
    const slim = JSON.parse(slimRun.stdout); const full = JSON.parse(fullRun.stdout);
    const { history, ...rest } = full;
    const ok = !('history' in slim) && Array.isArray(history) && history.length > 0 && slim.items[0]?.status === 'red' && JSON.stringify(slim) === JSON.stringify(rest);
    ctx.recorder.event('checklist.list.observed', { historyRows: history?.length ?? 0, status: slim.items[0]?.status, slimBytes: Buffer.byteLength(slimRun.stdout), fullBytes: Buffer.byteLength(fullRun.stdout) });
    return ok ? { ok: true } : { ok: false, reason: 'list-contract', diff: JSON.stringify({ slim, full }) };
  },
}];
