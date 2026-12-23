import { createRequire, syncBuiltinESMExports } from 'node:module';

export const ELANOUS_CHILD_VISIBLE = 'ELANOUS_CHILD_VISIBLE';
const customPromisify = Symbol.for('nodejs.util.promisify.custom');
const installed = Symbol.for('elanous.windows-child-hide');
type Env = Record<string, string | undefined>;
type Options = { windowsHide?: boolean; env?: Env };
type BunSpawner = { spawn: (...args: any[]) => unknown; spawnSync: (...args: any[]) => unknown };

export function withWindowsHide<T extends Options>(options: T, env: Env = process.env, force = false) {
  const childEnv = options.env ?? env;
  if (childEnv[ELANOUS_CHILD_VISIBLE] === '1') {
    const copy = { ...childEnv };
    delete copy[ELANOUS_CHILD_VISIBLE];
    return { ...options, windowsHide: false, env: copy };
  }
  return { ...options, windowsHide: force || options.windowsHide === undefined ? true : options.windowsHide };
}

function wrapCall(original: Function, env: Env, bun: boolean) {
  return function (this: unknown, ...args: unknown[]) {
    // Bun receives false even when node:child_process omitted the flag.
    let index = bun ? 0 : 1;
    if (Array.isArray(args[index])) index++;
    else if (!bun && args[1] == null && args.length > 2 && typeof args[2] === 'object') index++;
    if (typeof args[index] === 'function') args.splice(index, 0, {});
    args[index] = withWindowsHide((args[index] ?? {}) as Options, env, bun);
    return Reflect.apply(original, this, args);
  };
}

function wrap(target: object, methods: string[], env: Env, bun: boolean) {
  if (Object.hasOwn(target, installed)) return;
  const api = target as Record<string, Function>;
  for (const name of methods) {
    const original = api[name];
    if (typeof original !== 'function') continue;
    const wrapped = wrapCall(original, env, bun);
    // Electron's promisified execFile must still return { stdout, stderr }.
    const custom = Reflect.get(original, customPromisify);
    if (typeof custom === 'function') {
      Object.defineProperty(wrapped, customPromisify, { value: wrapCall(custom, env, bun) });
    }
    api[name] = wrapped;
  }
  Object.defineProperty(target, installed, { value: true });
}

export function installWindowsChildHide(o: {
  platform?: NodeJS.Platform;
  bun?: BunSpawner | undefined;
  childProcess?: object;
  env?: Env;
} = {}) {
  if ((o.platform ?? process.platform) !== 'win32') return;
  const env = o.env ?? process.env;
  const bun = 'bun' in o ? o.bun : o.childProcess ? undefined : globalThis.Bun;
  if (bun) wrap(bun, ['spawn', 'spawnSync'], env, true);
  if (o.childProcess || !process.versions.bun) {
    const childProcess = o.childProcess ?? createRequire(import.meta.url)('node:child_process');
    wrap(childProcess, ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'], env, false);
    if (!o.childProcess) syncBuiltinESMExports();
  }
}
