import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BROKER_EXE, BROKER_PROTOCOL, winPermissionRows } from '../../../../apps/desktop/src/os-permissions-win.js';
import { createNativeComputerUseHost, NativeHostUnavailable, type NativeInputBackend } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger, supervisedStep } from './rtcu-native-execute-through-gate.js';
import { permissions, winHelper } from './GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-WIN-UIACCESS-BROKER-SIGNED-PROOF', 'allowed', undefined],
  ['WIN-UIACCESS-WINDOW-MISMATCH', 'other-window', 'outside-allowlist'],
  ['WIN-UIACCESS-UNSIGNED', 'unsigned', 'broker-refused'],
  ['WIN-UIACCESS-TAMPERED', 'tampered', 'broker-refused'],
  ['WIN-UIACCESS-SECURE-DESKTOP', 'secure', 'needs-human:secure-desktop'],
  ['WIN-UIACCESS-STOP', 'stop', undefined],
  ['WIN-UIACCESS-PIPE-HANDOFF', 'switch', 'needs-human:secure-desktop'],
] as const;

// Only the OS observations and input receivers are synthetic. Exercise the real single-use admission.
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, event, reason]) => ({
  id, title: 'Supervised elevated input through the desktop host — ' + event,
  async run(ctx) {
    const root = join(ctx.universeRoot, id);
    mkdirSync(root, { recursive: true });
    const { host, session: brain } = supervisedBrain(root);
    const ledger = screenLedger(join(root, 'screen.jsonl'));
    const helper = winHelper({ secure: event === 'secure', elevated: true });
    const refresh = helper.refresh.bind(helper);
    helper.refresh = async () => ({ ...await refresh(), hwnd: event === 'other-window' ? '2' : '1' });
    const grant = { app: brain.targetApp, pid: 4242, startedAt: '2026-12-20T00:00:00Z', hwnd: '1' };
    const programFiles = 'C:\\Program Files';
    let probes = 0;
    const probe = { ...permissions.probe, broker: () => programFiles + '\\Elanous\\' + BROKER_EXE,
      signer: () => event === 'unsigned' ? null : event === 'tampered' ? 'untrusted' : 'fixture',
      uiAccess: () => true, protocol: () => { probes++; return BROKER_PROTOCOL; } };
    const policy = { enabled: true, programFiles: [programFiles], signers: ['fixture'], windows: [grant] };
    const raw: string[] = [], pipe: string[] = [], inputs: string[] = [], cards: unknown[] = [];
    const backend: NativeInputBackend = { platform: 'win32', async apply(cmd) { raw.push(cmd.cmdId); return { applied: true }; } };
    const desktop = createNativeComputerUseHost({ ...host, leaseRoot: root, brain: host.bind, backend, ledger: ledger.writer,
      windows: { spawnWin: () => helper, winPermissions: { probe, policy },
        executionParts: () => ({ ledger: { canWrite: () => true }, supervisor: host.supervisor, inputEngine: backend }),
        record(kind, data) { if (kind === 'hand.needs-human') cards.push(data.reason); },
        winBroker: { async deliver(cmd, window, signal) {
          pipe.push(cmd.cmdId);
          if (event === 'switch') return 'secure-desktop';
          if (signal.aborted || !isDeepStrictEqual(window, grant)) return 'stopped';
          inputs.push(cmd.line);
          return 'applied';
        } },
      } });
    const latch = new AbortController();
    const session = await desktop.bind({ goal: id, target_app: grant.app, data: { mode: 'drive' } }, latch.signal);
    const step = (cmd_id: string) => supervisedStep(session, { cmd_id, line: 'click 12 34' }, new AbortController().signal);
    try {
      const forged = await session.execute({ cmd_id: 'fake', line: 'click 12 34', supervised: true }, latch.signal) as { reason?: string };
      if (forged.reason !== 'no supervised delivery') return simWorldFailure(id, 'Forged admission');
      const reply = await step('first') as { ok: boolean; reason?: string };
      if (event === 'stop') {
        latch.abort();
        for (const id of ['second', 'third']) {
          try { await step(id); return simWorldFailure(id, 'Stop did not close the session'); }
          catch (error) { if (!(error instanceof NativeHostUnavailable)) throw error; }
        }
      }
      const rejected = reason === 'broker-refused';
      if (event === 'secure' && probes) return simWorldFailure(id, 'Broker started on secure desktop');
      const doctor = winPermissionRows(probe, policy)['uiaccess-broker'];
      const seen = { raw, pipe, inputs, cards, doctor, ok: reply.ok, reason: reply.reason, phases: ledger.rows.map(row => row.phase) };
      ctx.recorder.event('desktop.uiaccess', seen);
      if ((rejected && probes !== 0) || !isDeepStrictEqual(seen, {
        raw: [], pipe: !reason || event === 'switch' ? ['first'] : [], inputs: reason ? [] : ['click 12 34'],
        cards: reason === 'needs-human:secure-desktop' ? ['secure-desktop'] : [],
        doctor: rejected ? 'refused-unsigned' : 'signed-ok', ok: !reason, reason, phases: ['begin', reason ? 'failed' : 'applied'],
      })) return simWorldFailure(JSON.stringify(seen), id);
      return { ok: true };
    } finally { await session.close(); }
  },
}));
