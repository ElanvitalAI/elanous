import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import type { OfficeMemberDeps } from '../../../land-graph/office-member.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { runOffice, officePolicy, type OfficeDeps } from '../../../land-graph/win-office.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

export async function runOfficeMemberScene(ctx: SimWorldScenarioContext, fixture: typeof officeFixture = officeFixture): Promise<SimWorldScenarioOutcome> {
    const root = join(ctx.universeRoot, 'office-creation-failure');
    mkdirSync(root, { recursive: true });
    const calls: string[][] = [];
    const policy = { ...officePolicy(), min_members: 1 };
    const d: OfficeDeps = {
      root, base: 'base', baseSnapshot: 'base-snapshot', policy,
      lock: () => ({ unlock() {} }), freeGb: () => 1000,
      prepare: async () => { throw Error('unexpected preparation'); }, register: () => {},
      run(args) {
        calls.push([...args]);
        if (args[0] === 'list' && args.includes('-j')) return { status: 0, stdout: '[]' };
        if (args[0] === 'list') return { status: 0, stdout: 'ID: {22222222-2222-4222-8222-222222222222}' };
        if (args[0] === 'snapshot-list') return { status: 0, stdout: '{"snap":{"name":"base-snapshot"}}' };
        if (args[0] === 'clone') return { status: 1, stdout: '' };
        return { status: 1, stdout: '' };
      },
    };
    try {
      let failure = '';
      try { await runOffice('up', 'carrier', 1, d); } catch (e) { failure = String(e); }
      const journal = JSON.parse(readFileSync(join(root, 'carrier.json'), 'utf8')) as { members: { phase: string }[]; setupError?: string };
      // source: #63934 — a failure before group admission stops the group without retry.
      const creationFailed = failure.includes('Carrier operation failed: clone') && calls.filter(c => c[0] === 'clone').length === 1 && journal.members.length === 1 && journal.members.every(m => m.phase === 'retired') && !!journal.setupError;
      ctx.recorder.event('C3', { creationFailed, cloneAttempts: calls.filter(c => c[0] === 'clone').length, failure });
      if (!creationFailed) return simWorldFailure(`C3: creation failure not reported safely: ${failure}`);
      const changed = fixture(join(root, 'changed'), 'happy');
      changed.d.freeGb = () => Number.MAX_SAFE_INTEGER;
      const changedDeps: OfficeMemberDeps = changed.d;
      const handedBack: string[] = [];
      const waited: string[] = [];
      changedDeps.handBackPart = async (member) => { handedBack.push(member); };
      changedDeps.waitForPart = async (member) => { waited.push(member); };
      const change = async (args: string[]) => {
        const cli = new Command().exitOverride();
        registerWinOfficeCommands(cli, async () => changedDeps);
        await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
      };
      await change(['up', '--n', '4']);
      const roster = JSON.parse(readFileSync(changed.journal, 'utf8')) as { members: { name: string; uuid: string }[] };
      const prepare = changedDeps.prepare;
      changedDeps.prepare = async () => { throw Error('private external diagnostic'); };
      let prepareFailure = '';
      try { await change(['replace', roster.members[0]!.name]); } catch (error) { prepareFailure = String(error); }
      changedDeps.prepare = prepare;
      const safePreparationFailure = prepareFailure.includes('Guest preparation failed')
        && !prepareFailure.includes('private external diagnostic')
        && !readFileSync(changed.journal, 'utf8').includes('private external diagnostic')
        && roster.members.every(member => changed.vms.get(member.name) === 'running');
      ctx.recorder.event('C3-preparation', { measured: true, safePreparationFailure });
      if (!safePreparationFailure) return simWorldFailure('C3: guest preparation failure exposed diagnostics or damaged a member');
      const otherMembers = roster.members.slice(1);
      changed.calls.length = 0;
      await change(['remove', roster.members[0]!.name, '--now']);
      const afterChange = JSON.parse(readFileSync(changed.journal, 'utf8')) as { members: { name: string; phase: string }[] };
      const otherCalls = changed.calls.filter(args => args.some(arg => otherMembers.some(peer => arg === peer.name || arg === peer.uuid)));
      const removed = afterChange.members.some(member => member.name === roster.members[0]!.name && member.phase === 'retired');
      const othersIntact = otherMembers.every(peer => changed.vms.get(peer.name) === 'running');
      ctx.recorder.event('C1', { measured: true, peerCommands: otherCalls, peersIntact: othersIntact, removed });
      if (!removed || otherCalls.length || !othersIntact) return simWorldFailure('C1: single-member change touched another member or failed');

      const f = fixture(join(root, 'member'), 'happy');
      f.d.freeGb = () => Number.MAX_SAFE_INTEGER;
      const deps: OfficeMemberDeps = f.d;
      const invoke = async (args: string[]) => {
        const cli = new Command().exitOverride();
        registerWinOfficeCommands(cli, async () => deps);
        await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
      };
      await invoke(['up', '--n', '4']);
      const before = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string; uuid: string }[] };
      const target = before.members[0]!;
      const peers = before.members.slice(1);
      const controller = new AbortController();
      deps.signal = controller.signal;
      deps.handBackPart = async () => { controller.abort(); };
      f.calls.length = 0;
      let interrupted = '';
      try { await invoke(['remove', target.name, '--now']); } catch (e) { interrupted = String(e); }
      const after = JSON.parse(readFileSync(f.journal, 'utf8')) as { members: { name: string; phase: string }[] };
      const peerCommands = f.calls.filter(args => args.some(arg => peers.some(peer => arg === peer.name || arg === peer.uuid)));
      const peersIntact = peers.every(peer => f.vms.get(peer.name) === 'running' && after.members.some(member => member.name === peer.name && member.phase === 'prepared'));
      const recoverable = interrupted.includes('aborted') && after.members.some(member => member.name === target.name && member.phase === 'prepared');
      ctx.recorder.event('C4', { measured: true, recoverable, peersIntact, peerCommands });
      if (!recoverable || peerCommands.length || !peersIntact) return simWorldFailure('C4: interruption left unrecoverable state or touched another member');
      const replacement = fixture(join(root, 'replacement'), 'happy');
      replacement.d.freeGb = () => Number.MAX_SAFE_INTEGER;
      const replacementDeps: OfficeMemberDeps = replacement.d;
      const replace = async (args: string[]) => {
        const cli = new Command().exitOverride();
        registerWinOfficeCommands(cli, async () => replacementDeps);
        await cli.parseAsync(['win', 'office', ...args, '--carrier', 'sim-carrier'], { from: 'user' });
      };
      await replace(['up', '--n', '4']);
      const initial = JSON.parse(readFileSync(replacement.journal, 'utf8')) as { members: { name: string; uuid: string }[] };
      const replaceAbort = new AbortController();
      replacementDeps.signal = replaceAbort.signal;
      replacementDeps.handBackPart = async () => { replaceAbort.abort(); };
      let replaceError = '';
      try { await replace(['replace', initial.members[0]!.name]); } catch (e) { replaceError = String(e); }
      const replacementJournal = JSON.parse(readFileSync(replacement.journal, 'utf8')) as { members: { name: string; phase: string }[] };
      const originalIntact = initial.members.every(member => replacement.vms.get(member.name) === 'running' && replacementJournal.members.some(row => row.name === member.name && row.phase === 'prepared'));
      ctx.recorder.event('C4-replace', { measured: true, originalIntact, aborted: replaceError.includes('aborted') });
      if (!originalIntact || !replaceError.includes('aborted')) return simWorldFailure('C4: interrupted replacement damaged the original office');
      const handedBackNow = handedBack.length === 1 && handedBack[0] === roster.members[0]!.name && waited.length === 0;
      ctx.recorder.event('C2', { measured: true, handedBack, waited, handedBackNow });
      if (!handedBackNow) return simWorldFailure('C2: --now did not hand the affected in-flight part back');
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-B36CEB74-3F2E-42E9-B1DA-76EB4502EDAF-REST-OPEN',
  title: 'Office member changes preserve other members and their work',
  run: runOfficeMemberScene,
}];
