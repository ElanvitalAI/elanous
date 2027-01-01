// Types `eln green …` in a made-up HQ and gives back what a person sees. The ops-value door is the real one behind the Nexus handler.
import { Command } from 'commander';
import { registerGreenCommands, type GreenCliDeps } from '../../../cli/green-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { sceneClient } from '../supervisors/GOAL-MONEY-LEDGER-NEXUS-CRUD-PROOF.js';

export async function type(root: string, words: readonly string[], deps: GreenCliDeps = {}): Promise<{ said: string; code: number }> {
  const before = { state: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, code: process.exitCode, log: console.log, error: console.error }, said: string[] = [];
  // `eln sim run` names its own folder, and a named folder wins over ELANOUS_STATE_DIR, so the made-up HQ is named the same way while it is typed.
  const folder = getElanousConfigDirOverride(), by = getElanousConfigDirOverrideSource();
  const cli = new Command(); process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; setElanousConfigDir(root); process.exitCode = 0;
  console.log = console.error = (...a: unknown[]): void => { said.push(a.join(' ')); };
  try { registerGreenCommands(cli, { client: () => sceneClient(), ...deps }); await cli.parseAsync(['green', ...words], { from: 'user' }); return { said: said.join('\n'), code: Number(process.exitCode ?? 0) }; }
  finally { if (folder === undefined) resetElanousConfigDir(); else setElanousConfigDir(folder, by); console.log = before.log; console.error = before.error; process.exitCode = before.code ?? 0; if (before.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before.state;
    if (before.source === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = before.source; }
}
