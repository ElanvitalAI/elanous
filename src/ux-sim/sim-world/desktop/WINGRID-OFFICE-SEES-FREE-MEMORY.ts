import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { readCarrierMemoryMb } from '../../../land-graph/carrier-memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const uuid = '11111111-1111-4111-8111-111111111111';
const baseUuid = '22222222-2222-4222-8222-222222222222';
const expectedReserveMb = 8192;
const page = 4096;
export const vmStat = (freeGb: number, inactiveGb: number, speculativeGb = 0) =>
  `Mach Virtual Memory Statistics: (page size of ${page} bytes)\nPages free: ${freeGb * 1024 ** 3 / page}.\nPages inactive: ${inactiveGb * 1024 ** 3 / page}.\nPages speculative: ${speculativeGb * 1024 ** 3 / page}.`;

/** Synthetic carrier event: the only made-up parts are vm_stat and Parallels replies. */
export async function officeEvent(root: string, memory: string, n = 3) {
  const policy = officePolicy();
  const calls: string[][] = [];
  const vms = new Set<string>();
  const isolation = new Map<string, { clipboard: string; view: string }>();
  const sh = () => ({ status: 0, stdout: memory });
  const observedMb = readCarrierMemoryMb(sh);
  const d: OfficeDeps = {
    root, base: 'base', baseSnapshot: 'base-snapshot', policy,
    lock: () => ({ unlock() {} }), places: { path: join(root, 'places.json') },
    freeGb: () => observedMb === null ? NaN : observedMb / 1024,
    diskFreePct: () => 100,
    prepare: async () => {}, register: () => {},
    run(args) {
      calls.push(args);
      const [op, target] = args;
      if (op === 'list' && args.includes('-a') && args.includes('-j')) {
        return { status: 0, stdout: JSON.stringify([...vms].map(name => ({ name, uuid }))) };
      }
      if (op === 'set' && args.includes('--clipboard')) return { status: 1, stdout: '', stderr: 'unrecognized option --clipboard' };
      if (op === 'set' && args.includes('--clipboard-mode') && args.includes('--startup-view')) {
        isolation.set(target!, { clipboard: args[args.indexOf('--clipboard-mode') + 1]!, view: args[args.indexOf('--startup-view') + 1]! });
        return { status: 0, stdout: '' };
      }
      if (op === 'list' && args[1] === '-i' && args[2] === '-j') {
        const state = isolation.get(args[3]!) ?? { clipboard: 'bidirectional', view: 'window' };
        return { status: 0, stdout: JSON.stringify([{ 'Miscellaneous Sharing': { 'Shared clipboard mode': state.clipboard }, 'Startup and Shutdown': { 'Startup view': state.view } }]) };
      }
      if (op === 'list') return { status: 0, stdout: `ID: {${args[2] === 'base' ? baseUuid : uuid}}` };
      if (op === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
      if (op === 'clone') { vms.add(args[3]!); return { status: 0, stdout: '' }; }
      if (op === 'status') return { status: 0, stdout: `${target} stopped` };
      return { status: 0, stdout: '' };
    },
  };
  try {
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => d);
    await program.parseAsync(['win', 'office', 'up', '--carrier', 'carrier', '--n', String(n)], { from: 'user' });
    const journal = JSON.parse(readFileSync(join(root, 'carrier.json'), 'utf8'));
    return { result: journal, observedMb, calls };
  } catch (error) {
    return { error: String(error), observedMb, calls };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-OFFICE-SEES-FREE-MEMORY',
  title: 'Office admission sees reclaimable Mac memory',
  async run(ctx) {
    const root = join(ctx.universeRoot, `wingrid-memory-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    try {
      const enough = await officeEvent(root, vmStat(1, 50));
      const expectedEnough = 51 * 1024;
      if (enough.error || enough.observedMb !== expectedEnough || enough.result?.members.length !== 3) {
        return simWorldFailure(`expected 3 members with ${expectedEnough} MB from free+inactive pages; observed ${JSON.stringify(enough)}`, 'office admission did not use reclaimable memory');
      }
      const tooLittle = await officeEvent(join(root, 'too-little'), vmStat(1, 10));
      const expectedFailure = 'Error: Insufficient carrier free RAM: 11.00 GB available, 12.00 GB needed for 3 members; 2 would fit';
      if (tooLittle.error !== expectedFailure || tooLittle.calls.length !== 0) {
        return simWorldFailure(`expected refusal "${expectedFailure}" with no Parallels mutation; observed ${JSON.stringify(tooLittle)}`, 'refusal did not explain capacity');
      }
      const unreadable = await officeEvent(join(root, 'unreadable'), 'vm_stat: no answer');
      const expectedUnknown = 'Error: Insufficient or unknown carrier free RAM: availability was not measured; no members can be admitted';
      if (unreadable.error !== expectedUnknown || unreadable.calls.length !== 0) {
        return simWorldFailure(`expected refusal "${expectedUnknown}" with no Parallels mutation; observed ${JSON.stringify(unreadable)}`, 'unknown memory was not pinned');
      }
      ctx.recorder?.event('wingrid.office.memory', { expectedEnough, observedEnough: enough.observedMb, refusal: expectedFailure, unknown: expectedUnknown });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
