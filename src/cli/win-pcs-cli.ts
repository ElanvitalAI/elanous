import type { Command } from 'commander';
import { localNexusBaseUrl, readLocalNexusToken } from '../nexus/local-endpoint.js';
import { WIN_PCS_PATH, type PcsAction, type PcsReport } from '../rtcu/multi-os/pcs-door.js';

type Answer = { readonly status: number; readonly body: unknown };
export interface WinPcsCliDeps { readonly call?: (method: string, path: string) => Promise<Answer>; readonly out?: (line: string) => void; readonly fail?: (line: string) => void }
async function callLocal(method: string, path: string): Promise<Answer> {
  const base = localNexusBaseUrl(), token = readLocalNexusToken();
  if (!base || !token) throw new Error('Elanous is not running on this computer');
  const response = await fetch(`${base}${WIN_PCS_PATH}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}
function sayReport(report: PcsReport): string {
  return report.guests.map(pc => `${pc.name} · ${pc.state} · ${pc.ours ? 'ours' : 'yours'} · ${pc.can === 'ready' ? 'ready' : pc.why}`).join('\n') || report.say;
}
export function registerWinPcsCommands(program: Command, deps: WinPcsCliDeps = {}): void {
  const call = deps.call ?? callLocal, out = deps.out ?? console.log, fail = deps.fail ?? ((line: string) => { console.error(line); process.exitCode = 1; });
  const win = program.commands.find(command => command.name() === 'win') ?? program.command('win');
  const pcs = win.command('pcs').description('Show and wake or sleep this Mac\'s Windows virtual PCs').option('--json', 'Print the complete PC report as JSON');
  pcs.command('wake <pc>').description('Wake one of our virtual PCs').action((pc: string) => run('POST', `/` + encodeURIComponent(pc) + '/wake'));
  pcs.command('sleep <pc>').description('Sleep one of our virtual PCs').action((pc: string) => run('POST', `/` + encodeURIComponent(pc) + '/sleep'));
  pcs.action(async (opts: { json?: boolean }) => {
    try { const answer = await call('GET', ''); if (opts.json) out(JSON.stringify(answer.body)); else out(sayReport(answer.body as PcsReport)); if (answer.status >= 400) process.exitCode = 1; }
    catch (error) { fail(`win pcs: ${error instanceof Error ? error.message : String(error)}`); }
  });
  async function run(method: string, path: string): Promise<void> {
    try { const answer = await call(method, path); const body = answer.body as { ok?: boolean; reason?: string }; out(JSON.stringify(body)); if (answer.status >= 400 || body.ok === false) process.exitCode = 1; }
    catch (error) { fail(`win pcs: ${error instanceof Error ? error.message : String(error)}`); }
  }
}
export type { PcsAction };
