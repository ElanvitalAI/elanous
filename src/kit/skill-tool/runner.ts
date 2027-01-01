import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { inputValues, jsonPayload, plan, type LoadedTool, type ProcessTool } from './contract.js';
import type { skillTools } from './declarations.js';

type ReceiptCode = number | 'timeout' | 'spawn' | 'output-limit' | 'signal';
type Options = {
  env?: NodeJS.ProcessEnv;
  secret: (name: string) => Promise<string | undefined>;
};
type Catalog = ReturnType<typeof skillTools>;

export function skillToolRunner({ tools, policy, stateRoot }: Catalog, { env = process.env, secret }: Options) {
  const host = hostname();
  const baseEnv = Object.fromEntries(policy.inherit_env.map(name => [name, env[name]])) as NodeJS.ProcessEnv;
  const execute = (cmd: [string, ...string[]], cwd: string, childEnv: NodeJS.ProcessEnv, seconds: number, capture = false) =>
    new Promise<{ rc: ReceiptCode; stdout: string }>(done => {
      const [file, ...args] = cmd;
      const group = process.platform !== 'win32';
      const child = spawn(file, args, { cwd, env: childEnv, detached: group, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'ignore'] });
      let failure: ReceiptCode | undefined;
      const stop = (why: ReceiptCode) => {
        failure ??= why;
        try {
          if (group && child.pid) process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch { /* The process may have exited while the timer fired. */ }
        child.stdout?.destroy();
      };
      const timer = setTimeout(() => stop('timeout'), seconds * 1000);
      const chunks: Buffer[] = [];
      let bytes = 0;
      child.stdout?.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > policy.stdout_max_bytes) stop('output-limit');
        else chunks.push(chunk);
      });
      child.on('error', () => { failure ??= 'spawn'; });
      child.on('close', code => {
        clearTimeout(timer);
        done({ rc: failure ?? code ?? 'signal', stdout: Buffer.concat(chunks).toString('utf8') });
      });
    });

  function locate(tool: ProcessTool): string | undefined {
    for (const place of tool.locate) {
      const path = 'env' in place ? env[place.env] : place.path.replace(/^~\//, homedir() + '/');
      if (path && statSync(path, { throwIfNoEntry: false })?.isDirectory()) return resolve(path);
    }
  }

  async function inspect({ tool, approval }: LoadedTool) {
    const row = (why: string | null) => ({ tool: tool.id, ready: why === null, why, host });
    if (approval) return row(approval);
    if ('adapter' in tool) {
      const { probeBookforgePdf } = await import('./bookforge-adapter.js');
      return row(await probeBookforgePdf());
    }
    const cwd = locate(tool);
    if (!cwd) return row('locate');
    for (const check of tool.probe) {
      if ('file' in check) {
        if (!statSync(resolve(cwd, check.file), { throwIfNoEntry: false })?.isFile()) return row(`probe:${check.id}`);
      } else {
        const result = await execute(check.cmd, cwd, baseEnv, policy.probe_timeout_s, !!check.expect);
        if (result.rc !== 0 || (check.expect && !new RegExp(check.expect, 'u').test(result.stdout))) return row(`probe:${check.id}`);
      }
    }
    return row(null);
  }

  async function run(id: string, input: unknown, receiptFolder: string, say?: (line: string) => void) {
    const loaded: LoadedTool | undefined = tools.get(id);
    if (!loaded) throw new Error('Unknown skill tool');
    const { tool } = loaded;
    const folder = resolve(receiptFolder);
    if ('adapter' in tool) {
      const { bookforgeInputFailure, runBookforgeAdapter } = await import('./bookforge-adapter.js');
      try {
        const { folder: outDir, ...values } = inputValues(loaded, input, folder);
        return await runBookforgeAdapter(tool.adapter.aiTool, values, outDir!, stateRoot, say);
      } catch (error) {
        const manuscript = input && typeof input === 'object' && 'manuscript' in input ? input.manuscript : undefined;
        return bookforgeInputFailure(toolFailure(error), manuscript, folder);
      }
    }

    const values = inputValues(loaded, input, folder);
    const cwd = locate(tool);
    const ready = await inspect(loaded);
    if (!cwd || !ready.ready) throw new Error(`Tool unavailable (${ready.why})`);

    const childEnv = { ...baseEnv };
    const secrets: string[] = [];
    for (const name of tool.secrets ?? []) {
      const value = await secret(name).catch(() => undefined);
      if (!value) throw new Error(`Missing tool secret ${name}`);
      childEnv[tool.secret_env?.[name] ?? name] = value;
      secrets.push(value);
    }
    await mkdir(folder, { recursive: true });
    const runId = randomUUID();
    const receipts = join(folder, 'tool-runs.jsonl');
    const { steps, output, path } = plan(tool, values);
    let stdout = '';
    for (const [index, step] of steps.entries()) {
      const started = performance.now();
      const result = await execute(step.cmd, cwd, { ...childEnv, ...step.env },
        step.timeout_s ?? policy.step_timeout_s, index === steps.length - 1);
      const { rc } = result;
      const ms = Math.round(performance.now() - started);
      await appendFile(receipts, JSON.stringify({
        runId, tool: id, step: step.id, attempt: 1, rc, ms, host,
        envKeys: Object.keys(step.env ?? {}),
      }) + '\n', { mode: 0o600 });
      debug.log('elan.tool', `[elan-tool] tool=${id} step=${step.id} rc=${rc} ms=${ms} host=${host}`);
      if (rc !== 0) throw new Error(`Tool step ${step.id} failed (rc=${rc})`);
      stdout = result.stdout;
    }
    const json = jsonPayload(stdout, output.begin, output.end);
    if (secrets.some(value => stdout.includes(value) || json.includes(JSON.stringify(value).slice(1, -1)))) {
      throw new Error('Tool output refused by secret policy');
    }
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${runId}.tmp`;
    try {
      await writeFile(temp, json, { mode: 0o600, flag: 'wx' });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    return path;
  }

  return {
    probe: () => Promise.all([...tools.values()].map(loaded => inspect(loaded))),
    run,
  };
}

export function toolFailure(error: unknown): string {
  // Filesystem and process errors may carry user-supplied paths or arguments.
  return error instanceof Error && !('code' in error) ? error.message : 'Tool I/O failed';
}
