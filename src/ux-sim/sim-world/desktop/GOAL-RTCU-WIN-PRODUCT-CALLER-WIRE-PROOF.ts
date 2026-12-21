// GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF — RTCU-WIN-PRODUCT-CALLER-WIRE (0.4.22).
// S: 12-18 23:5x #48058 EDGE — the Windows run gate (winPermissionRows ⊕ decideWinTarget) was proven only by calling it directly;
//    the product's native ComputerUseHost never passed through it, so a secure desktop or an elevated window could still receive input.
// Q: through the product entry point (createNativeComputerUseHost on a win32 input backend → launchNativeHand → winGateBackend), does
//    a command on the secure desktop end needs-human with the input layer untouched · an elevated target with no uiAccess broker be
//    refused untouched · and a plain foreground window receive exactly the command — every case recorded on the screen ledger?
// REAL path: createNativeComputerUseHost (computer-use-host-native.ts) · launchNativeHand · winGateBackend · windowsHandPermissions ·
//   decideWinTarget · computerUseExecutionGate · the supervisor policy. Fakes: the Windows helper (secure desktop · elevation of the
//   bound window), the OS probe (build · broker absent), the input receiver behind the gate, the brain session, the screen ledger.
// Literal expectations · no OS input · no LLM · no shadow mode.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { NativeHandHelper, TargetBinding } from '../../../../apps/desktop/src/computer-use-engine.js';
import type { WinPermissionSource } from '../../../../apps/desktop/src/os-permissions-win.js';
import { createNativeComputerUseHost, type NativeInputBackend, type NativeInputCommand } from '../../../graph-runner/capability-providers/computer-use-host-native.js';
import { supervisedBrain } from '../elan/rtcu-elan-supervisor.js';
import { screenLedger, supervisedStep } from './rtcu-native-execute-through-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET_APP = 'FixtureApp';

export function winHelper(state: { secure: boolean; elevated: boolean }): NativeHandHelper {
  const binding = (): TargetBinding => ({ app: TARGET_APP, pid: 4242, startedAt: '2026-12-20T00:00:00Z', windows: [], frontmost: true, elevated: state.elevated });
  return {
    platform: 'windows',
    async bind() { return binding(); },
    async refresh() { return binding(); },
    async elements() { return []; },
    async secureDesktop() { return state.secure; },
    async watchStop() { return true; },
    async dispose() {},
  } as NativeHandHelper;
}

// a Windows 11 host (WGC available) · no uiAccess broker installed · «admin window control» off (the shipped default)
export const permissions: WinPermissionSource = {
  probe: { build: () => 22631, broker: () => null, signer: () => null, uiAccess: () => null, protocol: () => null, microphone: () => 'Allow' },
  policy: { enabled: false, signers: [], programFiles: [] },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-WIN-PRODUCT-CALLER-WIRE-PROOF',
  title: 'Windows 제품 호출자(네이티브 ComputerUseHost)는 실행 관문을 거친다 — 보안 데스크톱은 needs-human·입력 0 · 브로커 없는 관리자 창 거부·입력 0 · 일반 창만 입력 1',
  async run(ctx) {
    const root = join(ctx.universeRoot, `rtcu-win-${ctx.seed}`);
    const cases = [
      { name: 'secure-desktop', state: { secure: true, elevated: false }, phase: 'failed', reason: 'needs-human:secure-desktop' },
      { name: 'elevated-no-broker', state: { secure: false, elevated: true }, phase: 'failed', reason: 'admin-window-needs-broker' },
      { name: 'plain-window', state: { secure: false, elevated: false }, phase: 'applied', reason: undefined },
    ] as const;
    const seen: Record<string, unknown> = {};
    for (const [i, c] of cases.entries()) {
      const caseRoot = join(root, c.name); mkdirSync(caseRoot, { recursive: true });
      const brain = supervisedBrain(caseRoot);
      const received: NativeInputCommand[] = [];
      const raw: NativeInputBackend = { platform: 'win32', async apply(input: NativeInputCommand) { received.push({ ...input }); return { applied: true }; } };
      const ledger = screenLedger(join(caseRoot, 'screen.jsonl'));
      const { gateway, policy, supervisor, transport } = brain.host;
      const host = createNativeComputerUseHost({ gateway, policy, supervisor, transport, backend: raw, ledger: ledger.writer,
        brain: (request, signal) => brain.host.bind(request, signal),
        windows: { spawnWin: () => winHelper(c.state), winPermissions: permissions,
          // the execution gate's three parts present: a writable screen ledger · the supervisor elan · the input engine
          executionParts: () => ({ ledger: { canWrite: () => true }, supervisor: {}, inputEngine: raw }) } });
      const signal = new AbortController().signal;
      const session = await host.bind({ goal: `case ${c.name}`, target_app: TARGET_APP, data: { mode: 'drive' } }, signal);
      const cmdId = `c-${i}`;
      const line = 'click 12 34';
      const reply = await supervisedStep(session, { cmd_id: cmdId, line }, signal) as { ok?: boolean; reason?: string };
      await session.close();
      const applied = c.phase === 'applied';
      const expectedInput = applied ? [{ cmdId, line, verb: 'click', mode: 'drive', targetApp: TARGET_APP }] : [];
      const rows = ledger.rows.map(r => [r.cmdId, r.line, r.phase, r.reason]);
      seen[c.name] = { received, ok: reply.ok, reason: reply.reason, rows };
      if (reply.ok !== applied || reply.reason !== c.reason || !isDeepStrictEqual(received, expectedInput)
        || !isDeepStrictEqual(rows, [[cmdId, line, 'begin', undefined], [cmdId, line, c.phase, c.reason]]))
        return simWorldFailure(JSON.stringify(seen), `${c.name}: the product host's Windows gate decides input`);
    }
    ctx.recorder.event('rtcu-win-product-caller', seen);
    return { ok: true };
  },
}];
