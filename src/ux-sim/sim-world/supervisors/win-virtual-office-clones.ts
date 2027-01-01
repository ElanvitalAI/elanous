import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawnElanous, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { Command } from 'commander';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officePolicy, prepareOfficeGuest, registerOfficeMember, type OfficeDeps } from '../../../land-graph/win-office.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const officeSceneId = (s: string) => s === 'happy' ? 'WIN-VIRTUAL-OFFICE-CLONES' : `WIN-OFFICE-${(s === 'busy' ? 'doctor-timeout' : s).toUpperCase()}`;
export const cases = ['happy', 'low-ram', 'host-loss', 'doctor-timeout', 'busy'] as const;
export function officeFixture(root: string, scenario: typeof cases[number], crash = '') {
  mkdirSync(root, { recursive: true });
  const disk = join(root, 'vms.json'), journal = join(root, 'sim-carrier.json');
  const calls: string[][] = [], vms = new Map<string, string>(existsSync(disk) ? JSON.parse(readFileSync(disk, 'utf8')) : [['sim-base', 'base'], ['sim-unrelated', 'unrelated']]);
  const ids = new Map<string, string>(existsSync(disk + '.ids') ? JSON.parse(readFileSync(disk + '.ids', 'utf8')) : [...vms.keys()].map(name => [name, randomUUID()]));
  const persist = () => { writeFileSync(disk, JSON.stringify([...vms])); writeFileSync(disk + '.ids', JSON.stringify([...ids])); };
  // Keep an in-process carrier mutation durable so the lock's cross-process reload cannot erase it.
  const setId = ids.set.bind(ids);
  ids.set = (name, id) => { setId(name, id); writeFileSync(disk + '.ids', JSON.stringify([...ids])); return ids; };
  const die = () => process.kill(process.pid, 'SIGKILL');
  let lost = false, held = scenario === 'busy', repaired = false;
  const sharing = new Map<string, { clipboard: string; view: string }>();
  const policy = officePolicy();
  const d: OfficeDeps = {
    root, base: 'sim-base', baseSnapshot: 'sim-base-snapshot', policy,
    lock() {
      if (held) throw Error('vm-busy');
      const lock = join(root, 'lock');
      try { mkdirSync(lock); } catch { throw Error('vm-busy'); }
      // Other processes may have changed the fake carrier while this one waited.
      if (existsSync(disk)) { vms.clear(); for (const [name, state] of JSON.parse(readFileSync(disk, 'utf8'))) vms.set(name, state); }
      if (existsSync(disk + '.ids')) { ids.clear(); for (const [name, id] of JSON.parse(readFileSync(disk + '.ids', 'utf8'))) ids.set(name, id); }
      held = true; return { unlock() { held = false; rmSync(lock, { recursive: true }); } };
    },
    places: { path: join(root, 'places.json') },
    // The add scenarios grow the office to five PCs; provide that much simulated capacity.
    freeGb: () => scenario === 'low-ram' ? 0 : 5 * policy.per_vm_gb + policy.keepFreeMb / 1024,
    diskFreePct: () => 100,
    run(args) {
      calls.push(args);
      const [op, target] = args, vm = [...ids].find(([, id]) => id === target)?.[0] ?? target;
      if (op === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ 'sim-snapshot-id': { name: 'sim-base-snapshot' } }) };
      if (op === 'snapshot' && vm === 'sim-base') throw Error('Base snapshot mutation');
      if (op === 'list' && args[1] === '-i' && args[2] === '-j') {
        const s = sharing.get(args[3]!) ?? { clipboard: 'on', view: 'window' };
        return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': s.clipboard }, 'Startup and Shutdown': { 'Startup view': s.view } }]) };
      }
      if (op === 'list' && args[1] === '-i') return { status: 0, stdout: `ID: {${ids.get(args[2]!)}}` };
      if (op === 'set' && args.includes('--clipboard')) return { status: 1, stdout: '', stderr: 'unrecognized option --clipboard' };
      if (op === 'set' && args.includes('--clipboard-mode') && args.includes('--startup-view')) sharing.set(target!, { view: args[args.indexOf('--startup-view') + 1]!, clipboard: args[args.indexOf('--clipboard-mode') + 1]! });
      if (op === 'status' && crash === 'after-record') die();
      if (op === 'clone' && crash === 'before-work') die();
      if (lost) { lost = false; return { status: null, stdout: '', timedOut: true }; }
      if (op === 'exec' && args.at(-1)?.includes('eln doctor')) return scenario === 'doctor-timeout'
        ? { status: null, stdout: '', timedOut: true } : { status: 0, stdout: JSON.stringify({ env: [{ id: 'pwsh-runtime', status: 'ok', pwshRuntime: { arch: 'arm64' } }] }) };
      if (op === 'exec' && args.at(-1)?.includes('Test-Path')) return { status: 0, stdout: 'no' };
      if (op === 'clone') { vms.set(args[3]!, 'suspended'); ids.set(args[3]!, randomUUID()); persist(); if (crash === 'after-work') die(); if (!args.includes('--linked') || args[args.indexOf('--id') + 1] !== 'sim-snapshot-id' || args.at(-2) !== '--detach-external-hdd' || args.at(-1) !== 'yes') throw Error('Unsafe clone'); }
      if (op === 'set' && vms.get(vm!) !== 'stopped') throw Error('Cannot change suspended VM memory');
      if (op === 'start') {
        vms.set(vm!, 'running');
      }
      if (op === 'stop') {
        if (vms.get(vm!) === 'suspended' && !args.includes('--drop-state')) throw Error('Saved state must be dropped');
        vms.set(vm!, 'stopped');
      }
      if (op === 'delete') {
        if (vm === 'sim-base' || vm === 'sim-unrelated') throw Error('Deleted foreign VM');
        if (scenario === 'host-loss' && !repaired) { repaired = true; lost = true; return { status: null, stdout: '', timedOut: true }; }
        vms.delete(vm!); persist(); if (crash === 'after-delete') die();
      }
      persist();
      return { status: 0, stdout: op === 'list' ? JSON.stringify([...vms.keys()].map(name => ({ name, uuid: ids.get(name) }))) : op === 'status' ? `VM ${vm} ${vms.get(vm!)}` : '' };
    },
    prepare: async name => {
      if (crash === 'hold') { writeFileSync(join(root, 'ready'), 'ready'); await new Promise(r => setTimeout(r, 60000)); }
      await prepareOfficeGuest(d.run, name, policy);
    },
    register(name, active) {
      registerOfficeMember('sim-carrier', d.base, name, active, policy, { ledgerPath: join(root, 'world.jsonl') });
    },
  };
  return { d, calls, vms, ids, journal, recover() { lost = false; repaired = true; }, get lost() { return lost; } };
}
export async function officeScene(root: string, scenario: typeof cases[number]) {
  const f = officeFixture(root, scenario), { d, calls, vms } = f;
  const invoke = async (action: string) => {
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => d);
    await program.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
  };
  let refused = false, error = '';
  try { await invoke('up'); } catch (e) { refused = true; error = String(e); }
  const rows = () => foldWorld(readResourceLedger(join(root, 'world.jsonl')), new Date()).actors;
  const liveBefore = vms.size - 2, enrolled = rows().filter(a => a.meta.registryState === 'active').length;
  const tagged = rows().every(a => ['role:win-test', 'os:windows', 'arch:arm64', `prl-vm:${a.host}`].every(t => (a.meta.tags as string[]).includes(t)));
  if (scenario === 'happy') await invoke('status');
  if (scenario === 'host-loss') await invoke('down');
  const pending = scenario === 'host-loss' && process.exitCode === 1 && JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8')).members.some((m: { error?: string }) => m.error);
  f.recover();
  if (scenario !== 'busy') await invoke('down');
  const retired = rows().every(a => a.meta.registryState === 'retired');
  const checks = {
    happy: tagged && !refused && liveBefore === 3 && enrolled === 3 && vms.size === 2 && vms.get('sim-base') === 'base' && vms.get('sim-unrelated') === 'unrelated' && retired && calls.filter(a => a[0] === 'snapshot').length === 3,
    'low-ram': error.includes('free RAM') && refused && calls.length === 0 && enrolled === 0,
    'host-loss': !refused && liveBefore === 3 && pending && vms.size === 2 && vms.get('sim-base') === 'base' && vms.get('sim-unrelated') === 'unrelated' && retired,
    'doctor-timeout': error.includes('guest exec timeout') && refused && liveBefore === 0 && enrolled === 0 && calls.some(a => a[0] === 'delete'),
    busy: error.includes('vm-busy') && refused && calls.length === 0,
  };
  process.exitCode = 0;
  return { ok: !!checks[scenario], error, scenario, refused, liveBefore, enrolled, retired, pending: !!pending };
}
export const simWorldScenarios: readonly SimWorldScenario[] = cases.filter(s => s !== 'busy').map(scenario => ({
  id: officeSceneId(scenario), title: `Windows office ${scenario}`,
  async run(ctx) {
    const result = await officeScene(join(ctx.universeRoot, scenario), scenario);
    if (scenario === 'doctor-timeout') result.ok &&= (await officeScene(join(ctx.universeRoot, 'busy'), 'busy')).ok;
    if (scenario === 'happy') result.ok &&= await officeRestartProof(join(ctx.universeRoot, 'restart'));
    ctx.recorder.event('win-office', result);
    return result.ok ? { ok: true } : { ok: false, reason: 'office-lifecycle', diff: JSON.stringify(result) };
  },
}));

export async function officeRestartProof(root: string) {
  mkdirSync(root, { recursive: true });
  const preload = join(root, 'preload.ts'), product = join(import.meta.dir, '../../../land-graph/win-office.ts');
  writeFileSync(preload, `import { mock } from 'bun:test'; import * as product from ${JSON.stringify(product)};
import { officeFixture } from ${JSON.stringify(import.meta.path)};
const d = officeFixture(process.env.OFFICE_FIXTURE!, process.env.OFFICE_CRASH === 'doctor' ? 'doctor-timeout' : 'happy', process.env.OFFICE_CRASH).d;
mock.module(${JSON.stringify(product)}, () => ({ ...product, liveOfficeDeps: async () => d }));
if (process.env.OFFICE_SINK === 'broken') mock.module(${JSON.stringify(join(import.meta.dir, '../../../domains/standalone-log-sink.ts'))},
  () => ({ registerStandaloneLogSink: async () => { throw Error('synthetic log store failure'); } }));
await import(${JSON.stringify(join(import.meta.dir, '../../../../bin/elanous.mjs'))});`);
  const args = (dir: string, action: string) => ['--test=' + join(dir, 'state'), 'win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])];
  // A user's CLI is not in test mode; under `test` the product deliberately opens no log store.
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'development' };
  const options = (dir: string, crash = '') => ({ bin: preload, stateDir: join(dir, 'state'), cwd: join(import.meta.dir, '../../../..'), env: { ...env, OFFICE_FIXTURE: dir, OFFICE_CRASH: crash } });
  const run = (dir: string, action: string, crash = '') => spawnElanousSync(args(dir, action), { ...options(dir, crash), encoding: 'utf8', timeout: 30000 });
  // A failed setup rolls back cleanly, yet a later process still reports why, and its journal rows are queryable logs.
  const failed = join(root, 'setup-failed');
  if (run(failed, 'up', 'doctor').status === 0) return false;
  const seen = JSON.parse(String(run(failed, 'status').stdout).trim().split('\n').at(-1)!);
  if (!seen.setupError?.includes('guest exec timeout') || !seen.members.every((m: { phase: string }) => m.phase === 'retired')) return false;
  const logs = spawnElanousSync(['--test=' + join(failed, 'state'), 'logs', '--category', 'win.office', '--event', 'journal', '--json'],
    { stateDir: join(failed, 'state'), env, cwd: join(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 30000 });
  if (!String(logs.stdout).includes('guest exec timeout')) return false;
  // The log store fails in the real CLI: clones are still made, and `down` still removes and retires every one of them.
  const unlogged = join(root, 'unlogged');
  env.OFFICE_SINK = 'broken';
  const made = run(unlogged, 'up'), left = () => JSON.parse(readFileSync(join(unlogged, 'vms.json'), 'utf8')).length;
  if (made.status !== 0 || left() !== 5) return false;
  const reclaimed = run(unlogged, 'down');
  env.OFFICE_SINK = undefined;
  if (reclaimed.status !== 0 || left() !== 2 || !String(reclaimed.stderr).includes('synthetic log store failure')) return false;
  if (!JSON.parse(readFileSync(join(unlogged, 'sim-carrier.json'), 'utf8')).members.every((m: { phase: string }) => m.phase === 'retired')) return false;
  const concurrent = join(root, 'concurrent');
  const child = spawnElanous(args(concurrent, 'up'), { ...options(concurrent, 'hold'), stdio: 'ignore' });
  try {
    for (let i = 0; i < 600 && child.exitCode === null && child.signalCode === null && !existsSync(join(concurrent, 'ready')); i++) await new Promise(r => setTimeout(r, 50));
    if (!existsSync(join(concurrent, 'ready')) || !String(run(concurrent, 'up').stderr).includes('vm-busy')) return false;
  } finally { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; } }
  rmSync(join(concurrent, 'lock'), { recursive: true });
  if (run(concurrent, 'down').status !== 0) return false;
  for (const crash of ['before-work', 'after-work', 'after-record', 'after-delete']) {
    const dir = join(root, crash);
    if (crash === 'after-delete' && run(dir, 'up').status !== 0) return false;
    if (run(dir, crash === 'after-delete' ? 'down' : 'up', crash).signal !== 'SIGKILL') return false;
    // A second process cannot pass the still-held carrier lock, even after its peer dies.
    if (!String(run(dir, 'up').stderr).includes('vm-busy')) return false;
    rmSync(join(dir, 'lock'), { recursive: true }); // synthetic carrier's explicit dead-owner recovery
    if (!String(run(dir, 'up').stderr).includes('Office already exists')) return false;
    const result = run(dir, 'down');
    const j = JSON.parse(readFileSync(join(dir, 'sim-carrier.json'), 'utf8'));
    const remaining: [string, string][] = JSON.parse(readFileSync(join(dir, 'vms.json'), 'utf8'));
    if (crash === 'after-work') {
      if (result.status === 0 || !j.members.some((m: { error?: string }) => m.error?.includes('unconfirmed')) || remaining.length !== 3) return false;
    } else if (result.status !== 0 || remaining.length !== 2 || !j.members.every((m: { phase: string }) => m.phase === 'retired')) return false;
  }
  return true;
}
