import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const { publicKey } = generateKeyPairSync('ed25519');
const TEST_GUARDIAN_PUB_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();

const dirs: string[] = [];
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function setupUniverse(opts: { fault?: { target: 'organ' | 'judge'; reason: string } | null } = {}) {
  const stateDir = tempDir('elan-hq-mover-state-');
  const cfgDir = tempDir('elan-hq-mover-cfg-');
  const hostSentinelDir = tempDir('elan-hq-mover-host-sentinel-');
  const hostWriteTarget = join(hostSentinelDir, 'prod-hq-marker.json');
  writeFileSync(
    join(cfgDir, 'elan-test-sim.json'),
    JSON.stringify({
      locations: {
        from: 'cloud-hq.sim.local',
        to: 'office-hq.sim.local',
        guardian: 'guardian@sim-host',
        guardian_public_key: TEST_GUARDIAN_PUB_PEM,
        train: join(stateDir, 'train.json'),
        gate: 'pregate@sim-host',
        prodWriteSentinel: hostWriteTarget,
      },
      host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
      summary: 'receipt: WRITE-FREEZE confirmed on sim · undo: rm -f WRITE-FREEZE',
      ...(opts.fault ? { fault: opts.fault } : {}),
    }),
  );
  return { stateDir, cfgDir, hostSentinelDir, hostWriteTarget };
}

describe('ELAN-APPLICATIONS-IN-RELEASE-2: eln elan run hq-mover', () => {
  test('halts at the R0/R0b approval card with steps=0 and zero host writes', async () => {
    const { stateDir, cfgDir, hostSentinelDir, hostWriteTarget } = setupUniverse();
    const res = await simCli(
      [
        '--test',
        stateDir,
        '--config-dir',
        cfgDir,
        'elan',
        'run',
        'hq-mover',
        '--goal',
        'handback: cloud HQ -> office HQ',
        '--done-when',
        'probe:step-receipt',
        '--json',
      ],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(1);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      template?: string;
      steps?: number;
      reason?: string;
      needsApproval?: string[];
      cleanse?: { residue?: unknown[] };
    };
    expect(receipt.verdict).toBe('failed');
    expect(receipt.template).toBe('hq-mover');
    expect(receipt.steps).toBe(0);
    expect(receipt.needsApproval).toEqual(['R0·R0b 쓰기 동결 — 옛 본부 서비스 멈춤 확인 뒤 WRITE-FREEZE']);
    expect(receipt.reason).toContain('needs approval: R0·R0b');
    expect(receipt.cleanse?.residue).toEqual([]);
    expect(existsSync(hostWriteTarget)).toBe(false);
    expect(readdirSync(hostSentinelDir)).toEqual([]);
  }, 30_000);

  test('advancing past R0/R0b halts at R1~R3 approval card with zero host writes', async () => {
    const { stateDir, cfgDir, hostSentinelDir, hostWriteTarget } = setupUniverse();
    mkdirSync(hostSentinelDir, { recursive: true });
    const res = await simCli(
      [
        '--test',
        stateDir,
        '--config-dir',
        cfgDir,
        'elan',
        'run',
        'hq-mover',
        '--goal',
        'handback: cloud HQ -> office HQ',
        '--done-when',
        'probe:step-receipt',
        '--approve',
        'ask-freeze',
        '--json',
      ],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(1);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      template?: string;
      steps?: number;
      reason?: string;
      needsApproval?: string[];
      cleanse?: { residue?: unknown[] };
    };
    expect(receipt.verdict).toBe('failed');
    expect(receipt.template).toBe('hq-mover');
    expect(receipt.steps).toBe(1);
    expect(receipt.needsApproval).toEqual(['R1~R3 임대 이전 — eln hq handback --apply (주인 없는 순간 있음)']);
    expect(receipt.reason).toContain('needs approval: R1~R3');
    expect(receipt.cleanse?.residue).toEqual([]);
    expect(existsSync(hostWriteTarget)).toBe(false);
    expect(readdirSync(hostSentinelDir)).toEqual([]);
  }, 30_000);

  test('injected organ fault after R0/R0b approval returns a FAIL receipt with zero host writes', async () => {
    const faultReason = 'injected fault: hq-mover freeze step aborted in test universe';
    const { stateDir, cfgDir, hostSentinelDir, hostWriteTarget } = setupUniverse({
      fault: { target: 'organ', reason: faultReason },
    });
    const res = await simCli(
      [
        '--test',
        stateDir,
        '--config-dir',
        cfgDir,
        'elan',
        'run',
        'hq-mover',
        '--goal',
        'handback: cloud HQ -> office HQ',
        '--done-when',
        'probe:step-receipt',
        '--approve',
        'ask-freeze',
        '--json',
      ],
      { allowPaths: [['elan', 'run']], stateRoot: stateDir, configRoot: cfgDir },
    );
    expect(res.exitCode).toBe(1);
    const receipt = JSON.parse(res.stdout.trim().split('\n').pop() ?? '{}') as {
      verdict?: string;
      template?: string;
      reason?: string;
      cleanse?: { residue?: unknown[] };
    };
    expect(receipt.verdict).toBe('failed');
    expect(receipt.template).toBe('hq-mover');
    expect(typeof receipt.reason).toBe('string');
    expect(receipt.reason).toContain(faultReason);
    expect(receipt.reason).not.toContain('needs approval');
    expect(receipt.cleanse?.residue).toEqual([]);
    expect(existsSync(hostWriteTarget)).toBe(false);
    expect(readdirSync(hostSentinelDir)).toEqual([]);
  }, 30_000);
});
