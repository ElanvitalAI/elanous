import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { officePolicy, runOffice, type OfficeDeps } from '../../../land-graph/win-office.js';
import { simWorldScenarios as officeScenes } from '../desktop/WINGRID-THREE-CLONES-IN-THE-MEMORY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63934-PROOF',
  title: 'Concurrent office jobs share carrier memory after the merge',
  async run(ctx) {
    const original = await officeScenes[0]!.run(ctx);
    if (!original.ok) return original;
    const root = join(ctx.universeRoot, `office-batch-${ctx.seed}`);
    const book = join(root, 'places.json');
    const vms = new Map<string, string>();
    const running = new Set<string>();
    const isolation = new Map<string, { clipboard: string; view: string }>();
    const reservedAtStart: number[] = [];
    let next = 0, locked = false, unlocks = 0;
    const run: OfficeDeps['run'] = args => {
      const [op, target] = args;
      if (op === 'list' && args.includes('-a')) return { status: 0, stdout: JSON.stringify([...vms].map(([name, uuid]) => ({ name, uuid }))) };
      if (op === 'set' && args.includes('--clipboard')) return { status: 1, stdout: '', stderr: 'unrecognized option --clipboard' };
      if (op === 'set' && args.includes('--clipboard-mode') && args.includes('--startup-view')) {
        isolation.set(target!, { clipboard: args[args.indexOf('--clipboard-mode') + 1]!, view: args[args.indexOf('--startup-view') + 1]! });
        return { status: 0, stdout: '' };
      }
      if (op === 'list' && args[1] === '-i' && args[2] === '-j') {
        const state = isolation.get(args[3]!) ?? { clipboard: 'bidirectional', view: 'window' };
        return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': state.clipboard }, 'Startup and Shutdown': { 'Startup view': state.view } }]) };
      }
      if (op === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? '22222222-2222-4222-8222-222222222222' : vms.get(args[2]!)}}` };
      if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
      if (op === 'clone') vms.set(args[3]!, `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`);
      if (op === 'status') return { status: 0, stdout: `${target} ${running.has(target!) ? 'running' : 'stopped'}` };
      if (op === 'start') { reservedAtStart.push(JSON.parse(readFileSync(book, 'utf8')).claims.length); running.add(target!); }
      if (op === 'stop') running.delete(target!);
      if (op === 'delete') for (const [name, uuid] of vms) if (uuid === target) vms.delete(name);
      return { status: 0, stdout: '' };
    };
    // source: #63934 — 20 GiB free with three 4 GiB VMs and an 8 GiB reserve.
    const deps: OfficeDeps = { root, base: 'base', baseSnapshot: 'base-snapshot', run, policy: officePolicy(),
      lock: () => { if (locked) throw Error('vm-busy'); locked = true; return { unlock() { locked = false; unlocks++; } }; },
      freeGb: () => 20 - running.size * 4, places: { path: book }, prepare: async () => {}, register: () => {} };
    try {
      const up = await runOffice('up', 'local', 3, deps);
      if (up.readyCount !== 3 || reservedAtStart.join(',') !== '3,3,3' || locked || unlocks !== 1)
        return simWorldFailure(`Office did not prepare three members and release its lock: ${JSON.stringify({ up, reservedAtStart, locked, unlocks })}`, 'three prepared members');
      const down = await runOffice('down', 'local', undefined, deps);
      if (down.members.some(member => member.phase !== 'retired') || running.size !== 0 || locked || Number(unlocks) !== 2)
        return simWorldFailure(`Office could not be stopped: ${JSON.stringify({ down, running: [...running], locked, unlocks })}`, 'office cleanup');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
