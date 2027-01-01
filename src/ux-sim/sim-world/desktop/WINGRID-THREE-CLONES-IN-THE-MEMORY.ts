import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officePlacesWorld, officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { readPlaces } from '../../../land-graph/clone-places.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-THREE-CLONES-IN-THE-MEMORY',
  title: 'Simultaneous office starts share carrier memory',
  async run(ctx) {
    const root = join(ctx.universeRoot, `wingrid-places-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const vms = new Map<string, string>();
    const running = new Set<string>();
    const starts: string[] = [];
    const isolation = new Map<string, { clipboard: string; view: string }>();
    let next = 0, cancel = false, alive = true, freeGb = 20, used = 0;
    let observationDeps: OfficeDeps | undefined;
    let finish!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    const run: OfficeDeps['run'] = args => {
      const [op, target] = args;
      if (op === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...vms].map(([name, uuid]) => ({ name, uuid }))) };
      if (op === 'set' && args.includes('--clipboard')) return { status: 1, stdout: '', stderr: 'unrecognized option --clipboard' };
      if (op === 'set' && args.includes('--clipboard-mode') && args.includes('--startup-view')) isolation.set(target!, { clipboard: args[args.indexOf('--clipboard-mode') + 1]!, view: args[args.indexOf('--startup-view') + 1]! });
      if (op === 'list' && args[1] === '-i' && args[2] === '-j') {
        const state = isolation.get(args[3]!) ?? { clipboard: 'bidirectional', view: 'window' };
        return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': state.clipboard }, 'Startup and Shutdown': { 'Startup view': state.view } }]) };
      }
      if (op === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? '22222222-2222-4222-8222-222222222222' : vms.get(args[2]!)}}` };
      if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
      if (op === 'clone') { vms.set(args[3]!, `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`); return { status: 0, stdout: '' }; }
      if (op === 'status') return { status: 0, stdout: `${target} ${running.has(target!) ? 'running' : 'stopped'}` };
      if (op === 'start') { starts.push(target!); running.add(target!); }
      return { status: 0, stdout: '' };
    };
    const jobs = Array.from({ length: 5 }, (_, i) => {
      const d: OfficeDeps = {
        root: join(root, String(i)), base: 'base', baseSnapshot: 'base-snapshot', run,
        policy: { ...officePolicy(), min_members: 1, max_members: 5 }, lock: () => ({ unlock() {} }),
        freeGb: () => freeGb, prepare: () => hold, register: () => {},
        places: { path: join(root, 'places.json'), ownerAlive: () => alive, usedMb: vm => running.has(vm) ? used : 0, wait: async () => { if (cancel) throw Error('scene ended'); await new Promise(resolve => setTimeout(resolve, 5)); } },
      };
      observationDeps = d;
      const program = new Command().exitOverride();
      registerWinOfficeCommands(program, async () => d);
      return program.parseAsync(['win', 'office', 'up', '--carrier', 'local', '--n', '1'], { from: 'user' });
    });
    const waitFor = async (count: number) => {
      const end = Date.now() + 3000;
      while (starts.length < count && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
    };
    try {
      await waitFor(3);
      await new Promise(resolve => setTimeout(resolve, 40));
      if (starts.length !== 3) return simWorldFailure(`expected exactly 3 starts before any PC ends; observed ${starts.length} starts (${starts.join(', ')}). Owner death, a running PC after owner death, reduced usage, memory pressure and queued restarts were not observed.`, 'PC ends');
      freeGb = 8;
      await new Promise(resolve => setTimeout(resolve, 40));
      if (starts.length !== 3) return simWorldFailure(`expected 3 starts during memory pressure; observed ${starts.length} (${starts.join(', ')}).`, 'memory pressure');
      used = 2048;
      freeGb = 14;
      await new Promise(resolve => setTimeout(resolve, 40));
      if (starts.length !== 3) return simWorldFailure(`expected 3 starts with three PCs each using 2 GiB; observed ${starts.length} (${starts.join(', ')}).`, 'partial usage');
      running.delete(starts[0]!);
      freeGb = 16;
      await waitFor(4);
      if (Number(starts.length) !== 4) return simWorldFailure(`expected 4 starts after one PC ends; observed ${starts.length} (${starts.join(', ')}). The second queued restart was not observed.`, 'first queued restart');
      freeGb = 14;
      running.delete(starts[1]!);
      freeGb = 16;
      await waitFor(5);
      if (Number(starts.length) !== 5) return simWorldFailure(`expected 5 starts after two PCs end; observed ${starts.length} (${starts.join(', ')}).`, 'second queued restart');
      alive = false;
      const world = officePlacesWorld(observationDeps!);
      const book = join(root, 'places.json');
      const retained = await readPlaces(book, world);
      if (!retained.claims.some(claim => claim.vm === starts[2])) return simWorldFailure(`expected a running PC claim after owner death; observed ${JSON.stringify(retained.claims)}.`, 'running claim after owner death');
      running.delete(starts[2]!);
      const released = await readPlaces(book, world);
      if (released.claims.some(claim => claim.vm === starts[2])) return simWorldFailure(`expected the stopped PC claim to be returned after owner death; observed ${JSON.stringify(released.claims)}.`, 'stopped claim after owner death');
      return { ok: true };
    } finally {
      cancel = true;
      finish();
      await Promise.allSettled(jobs);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
