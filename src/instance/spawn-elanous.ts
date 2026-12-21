// 자식 elanous 기동의 단일 입구. 우주는 부모가 한 번 정해 ELANOUS_STATE_DIR 도장으로 물려준다.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type SpawnSyncOptions, type SpawnSyncReturns } from 'node:child_process';
import { resolve } from 'node:path';
import { stateDirSourceForChild } from '../agent/identity-env.js';
import { effectiveInstanceRoot, normRoot, prodInstanceRoot } from './resolve.js';
import { resolveHandWorkRoots } from './work-root.js';

const DEFAULT_BIN = resolve(import.meta.dir, '../../bin/elanous.mjs');

/** TEST-UNIVERSE-NO-OPS-ELN — 설치본 명령(`executable`)은 운영 우주를 가리킨다. 부모가 격리 우주(운영 뿌리가 아닌
 *  state-dir)를 정했는데도 설치본 eln 을 그대로 불러 주면 자식은 설치본 부트의 운영 해석(§설치본은 운영이다)을
 *  따라 시험 중에 운영 대기열·예산·우편을 읽는다(실측 2회차). 그래서 격리 우주에서는 executable 을 버리고
 *  부모 트리의 bin/elanous.mjs 로 갈아타고, config/state 가 뿌리 하나로 수렴하도록 `--config-dir <root>` 를
 *  argv 앞에 붙인다(원격 시험 우주 런처 src/worker/remote-universe.ts `treeArgv` 와 같은 자식 argv 계약).
 *  운영 우주(부모가 운영이거나 state-dir 이 운영 뿌리)에서는 종전과 동일 — 설치본 호출은 그대로 존중된다. */
function isolateInstalledExecutable(args: readonly string[], root: string, opts: SpawnElanousOptions): { command: string; args: string[] } {
  const executable = opts.executable?.trim();
  if (!executable) return { command: process.execPath, args: [opts.bin ?? DEFAULT_BIN, ...args] };
  const prodRoot = prodInstanceRoot();
  if (normRoot(root) === prodRoot) return { command: executable, args: [...args] }; // 운영 우주 — 설치본 그대로
  return { command: process.execPath, args: [opts.bin ?? DEFAULT_BIN, '--config-dir', root, ...args] };
}

export interface SpawnElanousOptions {
  /** 자식이 쓸 우주. 생략하면 부모의 effectiveInstanceRoot(). 명시한 값이 이긴다. */
  stateDir?: string;
  /** 실행할 elanous 진입 스크립트. 생략하면 이 트리의 bin/elanous.mjs. */
  bin?: string;
  /** Installed command entry (for callers that must honor the user's installed CLI). */
  executable?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export interface ElanousInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** 자식 기동 명세를 만든다. env 는 부모 env 위에 우주 도장(뿌리 ⊕ 출처)을 얹은 것이다. */
export function elanousInvocation(args: readonly string[], opts: SpawnElanousOptions = {}): ElanousInvocation {
  const root = opts.stateDir?.trim() || effectiveInstanceRoot();
  const base = opts.env ?? process.env;
  // WORKSPACE-BY-NEED: only a hand (seat-roles `workspace: worktree`) gets work roots — made here, so the TMPDIR it passes exists
  // (12-02 13:2x: land-run children got TMPDIR=<hq>/tmp/LAND-GRAPH nobody made). A loop / job / CLI identity passes nothing.
  const workRoots = resolveHandWorkRoots({ cwd: opts.cwd, env: base, ensureDirs: true, kind: 'job' });
  const entry = isolateInstalledExecutable(args, root, opts);
  return {
    command: entry.command,
    args: entry.args,
    env: {
      ...base,
      ...(workRoots ? workRoots.env : {}),
      ELANOUS_STATE_DIR: root,
      ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root, base),
    },
  };
}

export function spawnElanous(args: readonly string[], opts: SpawnElanousOptions & Omit<SpawnOptions, 'env' | 'cwd'> = {}): ChildProcess {
  const { stateDir: _s, bin: _b, executable: _x, env: _e, ...rest } = opts;
  const inv = elanousInvocation(args, opts);
  const workRoots = resolveHandWorkRoots({ cwd: opts.cwd, env: inv.env, ensureDirs: true, kind: 'job' }); // HAND-WORKSPACE: the cwd it picks exists
  return spawn(inv.command, inv.args, { ...rest, cwd: workRoots ? workRoots.effectiveCwd : opts.cwd, env: inv.env });
}

/** Bun IPC callers use the same child universe stamp as Node child processes. */
export function spawnElanousBun(
  args: readonly string[],
  opts: SpawnElanousOptions & Omit<Bun.SpawnOptions.SpawnOptions<'pipe', 'pipe', 'pipe'>, 'cmd' | 'env'>,
): Bun.Subprocess<'pipe', 'pipe', 'pipe'> {
  const { stateDir: _s, bin: _b, executable: _x, env: _e, ...spawnOptions } = opts;
  const inv = elanousInvocation(args, opts);
  const workRoots = resolveHandWorkRoots({ cwd: opts.cwd, env: inv.env, ensureDirs: true, kind: 'job' }); // HAND-WORKSPACE: the cwd it picks exists
  return Bun.spawn({ ...spawnOptions, ...(workRoots && !opts.cwd ? { cwd: workRoots.effectiveCwd } : {}), cmd: [inv.command, ...inv.args], env: inv.env });
}

export function spawnElanousSync(args: readonly string[], opts: SpawnElanousOptions & Omit<SpawnSyncOptions, 'env' | 'cwd'> = {}): SpawnSyncReturns<string | Buffer> {
  const { stateDir: _s, bin: _b, executable: _x, env: _e, ...rest } = opts;
  const inv = elanousInvocation(args, opts);
  const workRoots = resolveHandWorkRoots({ cwd: opts.cwd, env: inv.env, ensureDirs: true, kind: 'job' }); // HAND-WORKSPACE: the cwd it picks exists
  if (opts.bin === undefined && opts.executable === undefined &&
      (!opts.stateDir?.trim() || normRoot(opts.stateDir) === effectiveInstanceRoot(opts.env)) &&
      !rest.input && (!rest.stdio || rest.stdio === 'pipe') && !rest.shell &&
      ['side', 'release', 'work', 'msg', '--config-dir'].includes(args[0]!) && (!rest.encoding || ['utf8', 'utf-8', 'buffer'].includes(rest.encoding))) {
    try {
      const { hubReadSync } = require('../kit/hq-query-gate/client.js') as typeof import('../kit/hq-query-gate/client.js');
      const hit = hubReadSync(args, inv.env, rest.timeout);
      if (hit && (!rest.maxBuffer || Buffer.byteLength(hit.stdout) <= rest.maxBuffer)) {
        const encode = (s: string) => !rest.encoding || rest.encoding === 'buffer' ? Buffer.from(s) : s;
        const stdout = encode(hit.stdout), stderr = encode(hit.stderr);
        return { pid: 0, signal: null, status: hit.status, stdout, stderr, output: [null, stdout, stderr] };
      }
    } catch { /* a gate miss preserves the original spawn */ }
  }
  return spawnSync(inv.command, inv.args, { ...rest, cwd: workRoots ? workRoots.effectiveCwd : opts.cwd, env: inv.env });
}

/** Launch the installed CLI in the SSH account's production instance. The caller must resolve and authorize that route. */
export function spawnElanousSshSync(host: string, args: readonly string[], remoteEnv: Readonly<Record<string, string>>): SpawnSyncReturns<Buffer> {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host)) throw new Error('Invalid SSH destination');
  const command = elanousSshCommand(args, remoteEnv);
  return spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', host, command], { stdio: 'inherit' });
}

/** Also used inside a single worker SSH sweep alongside non-CLI probes. */
export function elanousSshCommand(args: readonly string[], remoteEnv: Readonly<Record<string, string>> = {}): string {
  const quote = (arg: string): string => "'" + arg.replaceAll("'", "'\\''") + "'";
  const assignments = Object.entries(remoteEnv).map(([name, value]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error('Invalid SSH environment name');
    return `${name}=${quote(value)}`;
  });
  return [...assignments, 'eln', ...args.map(quote)].join(' ');
}
