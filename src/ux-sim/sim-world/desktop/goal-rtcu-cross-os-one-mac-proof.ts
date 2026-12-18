// GOAL-RTCU-CROSS-OS-ONE-MAC-PROOF (0.4.21 · RTCU-CROSS-OS-ONE-MAC · SKYDIVE-RESPONSE §0a ⑦ · §6a).
//
// Proves the full cross-OS collaboration contract in an isolated test universe:
//   C1 — One spoken instruction → Windows (Parallels VM chosen via `experiment:allowed` world-ledger tag inside
//        `withSnapshot`) creates an artifact → screen ledger (E-ARTIFACT-REF) hands it to the Mac hand → one result
//        card, focus unchanged, only THINKING_LINE in progress, secrets/tool lines hidden.
//   E1 — Partial failure (Mac hand fails after Windows VM hand succeeded) keeps Windows result + restore status +
//        artifact ref on the same single card and reports the failed step and one-line reason.
//   U1 — VM unreachable (`resume` / `snapshot-switch` fails) + snapshot restore failure (invalidates result) +
//        no `experiment:allowed` host (never falls back to an untagged personal host).
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScreenLedger, type ScreenFrame } from '../../../../apps/desktop/src/computer-use-ledger.js';
import type { PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { THINKING_LINE } from '../../../rtcu/output-first-card.js';
import { renderCrossOsCard, runCrossOsOneMac, type CrossOsOutputCard } from '../../../rtcu/cross-os-one-mac.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SECRET = 'sk-proj-crossos9876543210SECRET';
const SECRET_PIXEL = 0xab;

function maskedFrame(app: string): ScreenFrame {
  const width = 32;
  const height = 24;
  const pixels = new Uint8Array(width * height * 4).fill(0x18);
  for (let y = 4; y < 12; y++) pixels.fill(SECRET_PIXEL, (y * width + 4) * 4, (y * width + 20) * 4);
  return {
    app,
    width,
    height,
    pixels,
    regions: [{ kind: 'field', role: 'password', name: 'Password', rect: [4, 4, 20, 12] }],
  };
}

function fakePrl(mode: 'ok' | 'resume-fail' | 'restore-fail'): { run: PrlRun; state: () => string } {
  let state = 'suspended';
  let switches = 0;
  const run: PrlRun = (args) => {
    const [verb] = args;
    if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}\n` };
    if (verb === 'snapshot-switch') {
      switches += 1;
      if (mode === 'restore-fail' && switches > 1) return { status: 1, stdout: '' };
      state = 'suspended';
      return { status: 0, stdout: '' };
    }
    if (verb === 'resume') {
      if (mode === 'resume-fail') return { status: 1, stdout: '' };
      state = 'running';
      return { status: 0, stdout: '' };
    }
    if (verb === 'suspend') {
      state = 'suspended';
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  return { run, state: () => state };
}

function cardLeakReason(card: CrossOsOutputCard): string | null {
  const json = JSON.stringify(card);
  const text = renderCrossOsCard(card);
  if (json.includes(SECRET) || text.includes(SECRET)) return 'secret leaked to card';
  if (text.includes('click') || json.includes('"lines"')) return 'tool line leaked to card';
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-CROSS-OS-ONE-MAC-PROOF',
  title: 'One instruction → Parallels Windows VM (experiment:allowed + snapshot) ⊕ Mac hand via E-ARTIFACT-REF → one card',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'cross-os-'));
    const ledgerPath = resourceLedgerPath(root);
    const personalHost = `sim-personal-${ctx.seed}`;
    const vmHost = `sim-vm-host-${ctx.seed}`;

    // Register one untagged personal Mac and one experiment:allowed host in the isolated world ledger.
    for (const [host, tags] of [
      [personalHost, ['os:macos', 'role:hand']],
      [vmHost, ['experiment:allowed', 'os:macos']],
    ] as const) {
      const wr = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'cross-os sim', kind: 'host', addTags: [...tags] }, { ledgerPath });
      if (wr.result !== 'applied') return simWorldFailure(wr.why, 'world host registration failed');
    }

    const instruction = {
      say: 'Windows 앱에서 차트를 만들어 Mac 문서에 붙여줘',
      windows: {
        app: 'Excel',
        task: 'click export chart',
        artifactWhat: 'quarterly-chart.png',
        frame: () => maskedFrame('Excel'),
      },
      mac: {
        app: 'Pages',
        task: 'click insert artifact',
        frame: () => maskedFrame('Pages'),
      },
    };

    // 1. C1 — Collaborative success (Windows VM + Mac via E-ARTIFACT-REF).
    const screenOk = createScreenLedger({ dir: join(root, 'screen-ok'), allowedApps: ['Excel', 'Pages'] });
    const prlOk = fakePrl('ok');
    const progress: string[] = [];
    let focus = 'user:Briefing.md';
    let macSawRefId = '';

    const okCard = await runCrossOsOneMac(instruction,
      { graph: 'rtcu-cross-os', run: `seed${ctx.seed}-ok`, node: 'cross-os' },
      {
        ledger: screenOk,
        ledgerPath,
        focus: { current: () => focus },
        prlRun: prlOk.run,
        vmTargetFor: h => ({ vm: `win11-${h.host}`, snapshot: '{clean-win11}' }),
        macHostName: `sim-mac-${ctx.seed}`,
        onProgress: line => progress.push(line),
        async runWindows({ target }) {
          return {
            ok: true,
            reason: 'Excel 차트 내보내기 완료',
            artifact: {
              id: `chart-${ctx.seed}`,
              what: 'quarterly-chart.png',
              app: 'Excel',
              where: `${target.vm}:C:\\Temp\\quarterly-chart.png`,
              os: 'windows',
              sha256: 'abc123',
            },
          };
        },
        async runMac({ artifact }) {
          macSawRefId = artifact.id;
          return { ok: true, reason: `Pages 에 ${artifact.what} 붙이기 완료` };
        },
      });

    const leakOk = cardLeakReason(okCard);
    ctx.recorder.event('rtcu.cross-os.ok', {
      status: okCard.status,
      vmHost: okCard.legs[0].host,
      restore: okCard.legs[0].restore?.ok,
      artifactId: okCard.artifactRef?.id,
    });
    if (leakOk) return simWorldFailure(leakOk, 'secret or tool line leaked');
    if (okCard.status !== 'done' || okCard.legs[0].host !== vmHost || okCard.legs[0].restore?.ok !== true
      || prlOk.state() !== 'suspended' || macSawRefId !== `chart-${ctx.seed}`
      || okCard.legs[1].status !== 'done' || okCard.focus.changed
      || progress.length !== 1 || progress[0] !== THINKING_LINE) {
      return simWorldFailure(JSON.stringify(okCard), 'cross-os collaboration failed');
    }
    const ledgerText = readFileSync(join(screenOk.dir, 'ledger.jsonl'), 'utf8');
    if (ledgerText.includes(SECRET)) return simWorldFailure('secret in screen ledger', 'screen ledger leaked secret');

    // 2. E1 — Partial failure: Mac hand fails after Windows VM succeeded (keeps Windows result on card).
    const screenPartial = createScreenLedger({ dir: join(root, 'screen-partial'), allowedApps: ['Excel', 'Pages'] });
    const prlPartial = fakePrl('ok');
    const partialCard = await runCrossOsOneMac(instruction,
      { graph: 'rtcu-cross-os', run: `seed${ctx.seed}-partial`, node: 'cross-os' },
      {
        ledger: screenPartial,
        ledgerPath,
        focus: { current: () => focus },
        prlRun: prlPartial.run,
        vmTargetFor: h => ({ vm: `win11-${h.host}`, snapshot: '{clean-win11}' }),
        async runWindows() { return { ok: true, reason: '차트 생성 완료' }; },
        async runMac() { return { ok: false, step: 'mac-attach', reason: `Pages 문서 잠김 (${SECRET})` }; },
      });
    const leakPartial = cardLeakReason(partialCard);
    ctx.recorder.event('rtcu.cross-os.partial-failure', {
      status: partialCard.status,
      winStatus: partialCard.legs[0].status,
      macStep: partialCard.legs[1].step,
    });
    if (leakPartial) return simWorldFailure(leakPartial, 'secret leaked in partial card');
    if (partialCard.status !== 'failed' || partialCard.legs[0].status !== 'done'
      || partialCard.legs[0].restore?.ok !== true || !partialCard.legs[0].artifactRef
      || partialCard.legs[1].status !== 'failed' || partialCard.legs[1].step !== 'mac-attach'
      || !partialCard.blocked?.what.includes('mac-attach')) {
      return simWorldFailure(JSON.stringify(partialCard), 'partial failure did not preserve Windows leg');
    }

    // 3. U1 — VM unreachable (`resume` fails): failed card names `resume`, Mac skipped.
    const screenDown = createScreenLedger({ dir: join(root, 'screen-down'), allowedApps: ['Excel', 'Pages'] });
    const prlDown = fakePrl('resume-fail');
    const downCard = await runCrossOsOneMac(instruction,
      { graph: 'rtcu-cross-os', run: `seed${ctx.seed}-down`, node: 'cross-os' },
      {
        ledger: screenDown,
        ledgerPath,
        focus: { current: () => focus },
        prlRun: prlDown.run,
        vmTargetFor: h => ({ vm: `win11-${h.host}`, snapshot: '{clean-win11}' }),
        async runWindows() { return { ok: true, reason: 'unreachable' }; },
        async runMac() { return { ok: true, reason: 'unreachable' }; },
      });
    ctx.recorder.event('rtcu.cross-os.vm-unreachable', {
      status: downCard.status,
      winStep: downCard.legs[0].step,
      macStatus: downCard.legs[1].status,
    });
    if (downCard.status !== 'failed' || downCard.legs[0].step !== 'resume' || downCard.legs[1].status !== 'skipped') {
      return simWorldFailure(JSON.stringify(downCard), 'vm unreachable did not surface resume failure');
    }

    // 4. Stop rule — Snapshot restore fails after Windows hand ran: result is invalidated.
    const screenRestore = createScreenLedger({ dir: join(root, 'screen-restore'), allowedApps: ['Excel', 'Pages'] });
    const prlRestore = fakePrl('restore-fail');
    let macRanAfterBadRestore = false;
    const restoreFailCard = await runCrossOsOneMac(instruction,
      { graph: 'rtcu-cross-os', run: `seed${ctx.seed}-restore`, node: 'cross-os' },
      {
        ledger: screenRestore,
        ledgerPath,
        focus: { current: () => focus },
        prlRun: prlRestore.run,
        vmTargetFor: h => ({ vm: `win11-${h.host}`, snapshot: '{clean-win11}' }),
        async runWindows() { return { ok: true, reason: '차트 생성 완료' }; },
        async runMac() { macRanAfterBadRestore = true; return { ok: true, reason: 'no-op' }; },
      });
    ctx.recorder.event('rtcu.cross-os.restore-invalidated', {
      status: restoreFailCard.status,
      winStep: restoreFailCard.legs[0].step,
      restoreOk: restoreFailCard.legs[0].restore?.ok,
    });
    if (macRanAfterBadRestore || restoreFailCard.status !== 'failed'
      || restoreFailCard.legs[0].step !== 'snapshot-restore' || restoreFailCard.legs[0].restore?.ok !== false) {
      return simWorldFailure(JSON.stringify(restoreFailCard), 'snapshot restore failure did not invalidate run');
    }

    // 5. Stop rule — Ledger without experiment:allowed host: needs-human, never uses personal host.
    const noExpDir = mkdtempSync(join(ctx.universeRoot, 'cross-os-no-exp-'));
    const noExpLedger = resourceLedgerPath(noExpDir);
    writeHost({ op: 'add', host: personalHost, health: 'ready', by: 'GUARDIAN', reason: 'personal only', kind: 'host', addTags: ['os:macos'] },
      { ledgerPath: noExpLedger });
    const noExpCard = await runCrossOsOneMac(instruction,
      { graph: 'rtcu-cross-os', run: `seed${ctx.seed}-noexp`, node: 'cross-os' },
      {
        ledger: createScreenLedger({ dir: join(noExpDir, 'screen'), allowedApps: ['Excel', 'Pages'] }),
        ledgerPath: noExpLedger,
        focus: { current: () => focus },
        prlRun: prlOk.run,
        vmTargetFor: h => ({ vm: `win11-${h.host}`, snapshot: '{clean-win11}' }),
        async runWindows() { return { ok: true, reason: 'no-op' }; },
        async runMac() { return { ok: true, reason: 'no-op' }; },
      });
    ctx.recorder.event('rtcu.cross-os.no-experiment-host', {
      status: noExpCard.status,
      winStep: noExpCard.legs[0].step,
    });
    if (noExpCard.status !== 'needs-human' || noExpCard.legs[0].step !== 'vm-select') {
      return simWorldFailure(JSON.stringify(noExpCard), 'untagged host was used without experiment:allowed');
    }

    return { ok: true };
  },
}];
