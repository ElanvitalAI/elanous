// ELANOUS-BROWSER-WORLD-BRIDGE — the real ports for processes that are Elanous itself (the companion hub · the CLI): the daemon
// this universe registered, the elanous CLI, a local argv run, and the brain door. The desktop builds its own (it reaches the
// daemon it already shows and asks the brain door through the CLI).

import { execFile, spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { daemonMcpPorts, type ToolRun, type WorldPorts } from './bridge.js';
import { memberPagePublishPort } from './member-publish.js';
import type { WorldPolicy } from './policy.js';
import type { BrainPick } from './receipts.js';

export function execArgv(bin: string, argv: readonly string[], opts: { cwd: string; timeoutMs: number; outputChars: number; jsonResponse?: boolean }): Promise<ToolRun> {
  return new Promise((resolve) => {
    execFile(bin, [...argv], { cwd: opts.cwd, timeout: opts.timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const out = !err && opts.jsonResponse ? String(stdout).trimEnd().slice(-opts.outputChars) : `${String(stdout)}${stderr ? `${stdout ? '\n' : ''}${String(stderr)}` : ''}`.trim();
      const text = out.length > opts.outputChars ? `${out.slice(0, opts.outputChars)}…` : out;
      if (!err) { resolve({ ok: true, text: text || '(no output)' }); return; }
      const e = err as NodeJS.ErrnoException & { killed?: boolean; code?: string | number };
      const code = e.code === 'ENOENT' ? 'not-found' : e.killed ? 'timeout' : 'exit';
      resolve({ ok: false, code, text: code === 'not-found' ? `${bin} is not installed here` : code === 'timeout' ? `stopped after ${opts.timeoutMs} ms${text ? `\n${text}` : ''}` : `${text || e.message}` });
    });
  });
}

/** Start `bin argv` in the background (its output goes to a log file next to the receipts). */
export function spawnDetached(bin: string, argv: readonly string[], logDir: string): ToolRun {
  mkdirSync(logDir, { recursive: true });
  const log = join(logDir, `run-${Date.now().toString(36)}.log`);
  const fd = openSync(log, 'a');
  try {
    const child = spawn(bin, [...argv], { detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
    child.unref();
    return { ok: true, text: `Started (pid ${child.pid ?? '?'}) — it reports back when done. Log: ${log}` };
  } catch (err) {
    return { ok: false, code: 'spawn', text: err instanceof Error ? err.message : String(err) };
  }
}

export function liveWorldPorts(policy: WorldPolicy, configDir: string, home = homedir()): WorldPorts {
  const baseUrl = (): string | null => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { resolveDaemonEndpoint } = require('../nexus/daemon-endpoint.js') as typeof import('../nexus/daemon-endpoint.js');
      return resolveDaemonEndpoint()?.baseUrl ?? null;
    } catch { return null; }
  };
  return {
    ...daemonMcpPorts(baseUrl, policy, fetch, () => { try { return readFileSync(join(configDir, 'acp-token'), 'utf8').trim() || null; } catch { return null; } }),
    publishMemberPage: memberPagePublishPort(configDir),
    runCli: async (argv, detach, limits) => detach
      ? spawnDetached(policy.cli.bin, argv, join(configDir, policy.receipts.dir, 'runs'))
      : execArgv(policy.cli.bin, argv, { cwd: home, timeoutMs: limits?.timeoutMs ?? policy.cli.timeoutMs, outputChars: limits?.outputChars ?? policy.shell.outputChars, jsonResponse: !!limits }),
    runLocal: (argv) => execArgv(argv[0]!, argv.slice(1), { cwd: home, timeoutMs: policy.shell.timeoutMs, outputChars: policy.shell.outputChars }),
    async chooseBrain(role): Promise<BrainPick | { refused: string }> {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { liveBrainDoor } = require('../kit/brain-door/live.js') as typeof import('../kit/brain-door/live.js');
      const choice = liveBrainDoor().ask({ role });
      return choice.ok ? { id: choice.id, model: choice.model, why: choice.why } : { refused: choice.refused };
    },
  };
}
