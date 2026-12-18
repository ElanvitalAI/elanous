import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenLedger, resolveArtifactRef, type ScreenFrame } from '../../apps/desktop/src/computer-use-ledger.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import type { PrlRun } from '../land-graph/win-scenario-prlctl-transport.js';
import { THINKING_LINE } from './output-first-card.js';
import { renderCrossOsCard, runCrossOsOneMac, selectExperimentVmHost } from './cross-os-one-mac.js';

function fakeFrame(app: string): ScreenFrame {
  const width = 16;
  const height = 16;
  const pixels = new Uint8Array(width * height * 4).fill(0x20);
  return {
    app,
    width,
    height,
    pixels,
    regions: [{ kind: 'field', role: 'password', name: 'Password', rect: [2, 2, 8, 6] }],
  };
}

function fakePrlRun(opts: { fail?: 'switch' | 'resume' | 'restore-fail' } = {}): {
  run: PrlRun;
  calls: string[][];
  state: () => string;
} {
  let state = 'suspended';
  let switchCount = 0;
  const calls: string[][] = [];
  const run: PrlRun = (args) => {
    calls.push(args);
    const [verb] = args;
    if (verb === 'status') return { status: 0, stdout: `VM x exist ${state}\n` };
    if (verb === 'snapshot-switch') {
      switchCount += 1;
      if (opts.fail === 'switch') return { status: 1, stdout: '' };
      if (opts.fail === 'restore-fail' && switchCount > 1) return { status: 1, stdout: '' };
      state = 'suspended';
      return { status: 0, stdout: '' };
    }
    if (verb === 'resume') {
      if (opts.fail === 'resume') return { status: 1, stdout: '' };
      state = 'running';
      return { status: 0, stdout: '' };
    }
    if (verb === 'suspend') {
      state = 'suspended';
      return { status: 0, stdout: '' };
    }
    return { status: 0, stdout: '' };
  };
  return { run, calls, state: () => state };
}

function setupWorld(dir: string, hosts: Array<[string, string[]]>): string {
  const ledgerPath = resourceLedgerPath(dir);
  for (const [host, tags] of hosts) {
    const res = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'cross-os unit', kind: 'host', addTags: tags }, { ledgerPath });
    expect(res.result).toBe('applied');
  }
  return ledgerPath;
}

const ref = { graph: 'rtcu-cross-os', run: 'r1', node: 'cross-os' };
const baseInstruction = {
  say: 'Windows 차트 이미지를 만들어 Mac 문서에 붙여줘',
  windows: {
    app: 'Excel',
    task: 'export summary chart png',
    artifactWhat: 'summary-chart.png',
    frame: () => fakeFrame('Excel'),
  },
  mac: {
    app: 'Pages',
    task: 'attach exported chart',
    frame: () => fakeFrame('Pages'),
  },
};

test('selectExperimentVmHost picks only experiment:allowed hosts and never untagged hosts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-os-sel-'));
  try {
    const ledgerPath = setupWorld(dir, [
      ['sim-personal', ['os:macos', 'role:hand']],
      ['sim-vm-host', ['experiment:allowed', 'os:macos']],
    ]);
    const picked = selectExperimentVmHost({ ledgerPath });
    expect(picked?.host).toBe('sim-vm-host');

    const dirNone = mkdtempSync(join(tmpdir(), 'cross-os-none-'));
    try {
      const noExp = setupWorld(dirNone, [['sim-personal', ['os:macos']]]);
      expect(selectExperimentVmHost({ ledgerPath: noExp })).toBeNull();
    } finally {
      rmSync(dirNone, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collaborates Windows VM hand + Mac hand via E-ARTIFACT-REF into one card with snapshot restored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-os-ok-'));
  try {
    const ledgerPath = setupWorld(dir, [
      ['sim-personal', ['os:macos']],
      ['sim-vm-host', ['experiment:allowed', 'os:macos']],
    ]);
    const ledger = createScreenLedger({ dir: join(dir, 'screen'), allowedApps: ['Excel', 'Pages'] });
    const prl = fakePrlRun();
    const progress: string[] = [];
    let attachedWhere = '';

    const card = await runCrossOsOneMac(baseInstruction, ref, {
      ledger,
      ledgerPath,
      focus: { current: () => 'user:Report.docx' },
      prlRun: prl.run,
      vmTargetFor: (h) => ({ vm: `win11-${h.host}`, snapshot: '{clean-snap}' }),
      macHostName: 'sim-local-mac',
      onProgress: line => progress.push(line),
      async runWindows({ target }) {
        return {
          ok: true,
          reason: '차트 생성 완료',
          artifact: {
            id: 'art-chart-1',
            what: 'summary-chart.png',
            app: 'Excel',
            where: `${target.vm}:C:\\Out\\summary-chart.png`,
            os: 'windows',
            sha256: 'deadbeef',
          },
        };
      },
      async runMac({ artifact }) {
        attachedWhere = artifact.where;
        return { ok: true, reason: 'Pages 에 차트 붙이기 완료' };
      },
    });

    expect(progress).toEqual([THINKING_LINE]);
    expect(card.status).toBe('done');
    expect(card.focus.changed).toBe(false);
    expect(prl.state()).toBe('suspended');
    expect(attachedWhere).toBe('win11-sim-vm-host:C:\\Out\\summary-chart.png');
    expect(card.artifactRef?.id).toBe('art-chart-1');
    expect(resolveArtifactRef(ledger.rows(), { os: 'windows', app: 'Excel' })?.id).toBe('art-chart-1');
    expect(card.legs[0]).toMatchObject({ os: 'windows', host: 'sim-vm-host', status: 'done', restore: { ok: true, state: 'suspended' } });
    expect(card.legs[1]).toMatchObject({ os: 'macos', host: 'sim-local-mac', status: 'done' });
    const rendered = renderCrossOsCard(card);
    expect(rendered).toContain('[Windows VM] done');
    expect(rendered).toContain('[Mac] done');
    expect(rendered).toContain('E-ARTIFACT-REF');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('partial failure: Mac failure preserves Windows result, restore status and artifact ref on one card', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-os-e1-'));
  try {
    const ledgerPath = setupWorld(dir, [['sim-vm-host', ['experiment:allowed', 'os:macos']]]);
    const ledger = createScreenLedger({ dir: join(dir, 'screen'), allowedApps: ['Excel', 'Pages'] });
    const prl = fakePrlRun();
    const secret = 'sk-proj-abc1234567890SECRET';

    const card = await runCrossOsOneMac(baseInstruction, ref, {
      ledger,
      ledgerPath,
      focus: { current: () => 'user:Notes' },
      prlRun: prl.run,
      vmTargetFor: () => ({ vm: 'win11-vm', snapshot: '{clean}' }),
      async runWindows() {
        return { ok: true, reason: '차트 생성 완료' };
      },
      async runMac() {
        return { ok: false, step: 'mac-paste', reason: `Pages 창 응답 없음 ${secret}` };
      },
    });

    expect(card.status).toBe('failed');
    expect(card.legs[0].status).toBe('done');
    expect(card.legs[0].restore?.ok).toBe(true);
    expect(card.legs[0].artifactRef).toBeDefined();
    expect(card.legs[1]).toMatchObject({ os: 'macos', status: 'failed', step: 'mac-paste' });
    expect(card.legs[1].reason).toContain('Pages 창 응답 없음');
    expect(card.blocked?.what).toContain('mac-paste');
    expect(JSON.stringify(card)).not.toContain(secret);
    expect(renderCrossOsCard(card)).not.toContain(secret);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot restore failure invalidates a succeeded Windows VM run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cross-os-restore-'));
  try {
    const ledgerPath = setupWorld(dir, [['sim-vm-host', ['experiment:allowed', 'os:macos']]]);
    const ledger = createScreenLedger({ dir: join(dir, 'screen'), allowedApps: ['Excel', 'Pages'] });
    const prl = fakePrlRun({ fail: 'restore-fail' });
    let macCalled = false;

    const card = await runCrossOsOneMac(baseInstruction, ref, {
      ledger,
      ledgerPath,
      focus: { current: () => 'user:Notes' },
      prlRun: prl.run,
      vmTargetFor: () => ({ vm: 'win11-vm', snapshot: '{clean}' }),
      async runWindows() {
        return { ok: true, reason: '차트 생성' };
      },
      async runMac() {
        macCalled = true;
        return { ok: true, reason: '붙이기' };
      },
    });

    expect(macCalled).toBe(false);
    expect(card.status).toBe('failed');
    expect(card.legs[0]).toMatchObject({ status: 'failed', step: 'snapshot-restore', restore: { ok: false } });
    expect(card.legs[1].status).toBe('skipped');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
