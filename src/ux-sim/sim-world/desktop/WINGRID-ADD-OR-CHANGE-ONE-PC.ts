import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeOfficeWorld(root: string, initialFreeGb: number, extra: Partial<OfficeMemberDeps> = {}) {
  mkdirSync(root, { recursive: true });
  const policy = officePolicy();
  const calls: string[][] = [];
  const vms = new Map<string, string>();
  const ids = new Map<string, string>([['sim-base', randomUUID()]]);
  const isolation = new Map<string, { clipboard: string; view: string }>();
  let freeGb = initialFreeGb;
  const d: OfficeDeps & OfficeMemberDeps = {
    root, base: 'sim-base', baseSnapshot: 'sim-base-snapshot', policy,
    places: { path: join(root, 'places.json'), usedMb: vm => {
      const name = [...ids].find(([, id]) => id === vm)?.[0];
      return name && vms.get(name) === 'running' ? policy.per_vm_gb * 1024 : 0;
    } },
    lock: () => ({ unlock() {} }),
    freeGb: () => freeGb,
    prepare: async () => {},
    register: () => {},
    ...extra,
    run(args) {
      calls.push(args);
      const [op, target] = args;
      const vm = [...ids].find(([, id]) => id === target)?.[0] ?? target;
      if (op === 'list' && args.includes('-a') && args.includes('-j')) {
        return { status: 0, stdout: JSON.stringify([...vms.keys()].map(name => ({ name, uuid: ids.get(name)! }))) };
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
      if (op === 'list' && args[1] === '-i') return { status: 0, stdout: `ID: {${ids.get(args[2]!)}}` };
      if (op === 'snapshot-list') return { status: 0, stdout: JSON.stringify({ 'snap-1': { name: 'sim-base-snapshot' } }) };
      if (op === 'clone') {
        const name = args[3]!;
        vms.set(name, 'suspended');
        ids.set(name, randomUUID());
        return { status: 0, stdout: '' };
      }
      if (op === 'status') return { status: 0, stdout: `${target} ${vms.get(vm!) ?? 'stopped'}` };
      if (op === 'stop') { if (vms.get(vm!) === 'running') freeGb += policy.per_vm_gb; vms.set(vm!, 'stopped'); return { status: 0, stdout: '' }; }
      if (op === 'start') { if (vms.get(vm!) !== 'running') freeGb -= policy.per_vm_gb; vms.set(vm!, 'running'); return { status: 0, stdout: '' }; }
      if (op === 'delete') {
        if (vms.get(vm!) === 'running') freeGb += policy.per_vm_gb;
        vms.delete(vm!);
        return { status: 0, stdout: '' };
      }
      return { status: 0, stdout: '' };
    },
  };
  const runCli = async (argv: string[]) => {
    const program = new Command().exitOverride();
    registerWinOfficeCommands(program, async () => d);
    await program.parseAsync(argv, { from: 'user' });
  };
  const journal = () => JSON.parse(readFileSync(join(root, 'sim-carrier.json'), 'utf8'));
  return { d, calls, vms, ids, runCli, journal, setFreeGb: (value: number) => { freeGb = value; } };
}

function touchesPeer(calls: string[][], peers: { name: string; uuid?: string }[]): string[] {
  const forbidden = new Set(peers.flatMap(p => p.uuid ? [p.name, p.uuid] : [p.name]));
  return calls.filter(args => args.some(a => forbidden.has(a))).map(a => a.join(' '));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-ADD-OR-CHANGE-ONE-PC',
  title: 'One PC of the office is added, taken out or replaced while the others work',
  async run(ctx) {
    const root = join(ctx.universeRoot, `wingrid-member-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    try {
      // C1 + U1 + Done: office of 3, member 2 does not answer -> replace 2, no calls name 1 or 3.
      const w1 = makeOfficeWorld(join(root, 'replace-create-first'), 20, { handBackPart: async () => {} });
      await w1.runCli(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3']);
      const [m1, m2, m3] = w1.journal().members;
      w1.calls.length = 0;
      await w1.runCli(['win', 'office', 'replace', '2', '--carrier', 'sim-carrier']);
      const j1 = w1.journal();
      const peerCalls = touchesPeer(w1.calls, [m1, m3]);
      if (peerCalls.length > 0 || j1.readyCount !== 3 || j1.members.find((m: { name: string }) => m.name === m2.name)?.phase !== 'retired') {
        return simWorldFailure('C1-replace-create-first', `Expected 0 calls to peers [1,3], readyCount=3, and ${m2.name} retired; observed peerCalls=${JSON.stringify(peerCalls)}, readyCount=${j1.readyCount}`);
      }

      // Replace when memory does not allow creating first -> removes first, then creates.
      // source: #63934 — three 4 GB members plus the 8 GB carrier reserve.
      const w2 = makeOfficeWorld(join(root, 'replace-remove-first'), 20, { handBackPart: async () => {} });
      await w2.runCli(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3']);
      // source: #63934 — external pressure leaves less than one member's 4 GB.
      w2.setFreeGb(2);
      w2.calls.length = 0;
      await w2.runCli(['win', 'office', 'replace', '2', '--carrier', 'sim-carrier']);
      const firstMutIdx = w2.calls.findIndex(c => c[0] === 'delete' || c[0] === 'clone');
      if (w2.calls[firstMutIdx]?.[0] !== 'delete' || w2.journal().readyCount !== 3) {
        return simWorldFailure('replace-remove-first', `Expected delete before clone when free RAM < per_vm_gb; observed firstMut=${w2.calls[firstMutIdx]?.[0]}, readyCount=${w2.journal().readyCount}`);
      }

      // Add 4th PC, then remove --now (C2: part handed back to line, no wait), then refuse remove below min_members (3).
      const line: string[] = [];
      let waited = false;
      const w3 = makeOfficeWorld(join(root, 'add-remove-now'), 24, {
        waitForPart: async () => { waited = true; },
        handBackPart: async (name) => { line.push(`part-from-${name}`); },
      });
      await w3.runCli(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3']);
      await w3.runCli(['win', 'office', 'add', '--carrier', 'sim-carrier']);
      if (w3.journal().readyCount !== 4) {
        return simWorldFailure('add-member', `Expected readyCount=4 after add; observed ${w3.journal().readyCount}`);
      }
      const fourth = w3.journal().members[3];
      await w3.runCli(['win', 'office', 'remove', fourth.name, '--carrier', 'sim-carrier', '--now']);
      if (waited || line[0] !== `part-from-${fourth.name}` || w3.journal().readyCount !== 3) {
        return simWorldFailure('C2-remove-now', `Expected part handed to line without waiting and readyCount=3; observed waited=${waited}, line=${JSON.stringify(line)}, readyCount=${w3.journal().readyCount}`);
      }
      let minRefused = '';
      try { await w3.runCli(['win', 'office', 'remove', '1', '--carrier', 'sim-carrier']); }
      catch (e) { minRefused = String(e); }
      if (!minRefused.includes('Expected at least 3 members')) {
        return simWorldFailure('min-members-guard', `Expected refusal below min_members=3; observed "${minRefused}"`);
      }

      // E1: new member cannot be made -> healthy members and journal preserved, failure states expected/observed.
      // source: #63934 — four 4 GB members plus the 8 GB carrier reserve.
      const w4 = makeOfficeWorld(join(root, 'e1-create-fails'), 24);
      await w4.runCli(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3']);
      w4.d.prepare = async () => { throw Error('guest doctor failed'); };
      let e1Err = '';
      try { await w4.runCli(['win', 'office', 'add', '--carrier', 'sim-carrier']); }
      catch (e) { e1Err = String(e); }
      const j4 = w4.journal();
      if (!e1Err.includes('Guest preparation failed') || e1Err.includes('guest doctor failed') || JSON.stringify(j4).includes('guest doctor failed') || j4.readyCount !== 3 || j4.members.some((m: { phase: string }) => m.phase === 'creating' || m.phase === 'booting')) {
        return simWorldFailure('E1-new-member-fails', `Expected preserved readyCount=3 and no partial member; observed err="${e1Err}", journal=${JSON.stringify(j4)}`);
      }

      ctx.recorder?.event('wingrid.office.add-failure', { publicError: e1Err, safeError: true, readyCount: j4.readyCount });

      // E2: command ended in the middle (AbortSignal) -> no partial state, error states expected/observed.
      const ac = new AbortController();
      const w5 = makeOfficeWorld(join(root, 'e2-abort-mid'), 20, { handBackPart: async () => {} });
      await w5.runCli(['win', 'office', 'up', '--carrier', 'sim-carrier', '--n', '3']);
      w5.d.signal = ac.signal;
      w5.d.prepare = async () => { ac.abort('user cancelled'); };
      let e2Err = '';
      try { await w5.runCli(['win', 'office', 'replace', '2', '--carrier', 'sim-carrier']); }
      catch (e) { e2Err = String(e); }
      const j5 = w5.journal();
      if (!/expected/i.test(e2Err) || !/observed/i.test(e2Err) || !/abort/i.test(e2Err) || j5.readyCount !== 3 || j5.members.some((m: { phase: string }) => m.phase === 'creating' || m.phase === 'booting')) {
        return simWorldFailure('E2-mid-abort', `Expected expected/observed abort error and readyCount=3; observed err="${e2Err}", journal=${JSON.stringify(j5)}`);
      }

      ctx.recorder?.event('wingrid.office.member', { replaced: m2.name, readyCount: j1.readyCount, line });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
