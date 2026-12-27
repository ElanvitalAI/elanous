import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dir, 'fleet-road.py');

function setupEnv() {
  const root = mkdtempSync(join(tmpdir(), 'fleet-road-test-'));
  const binDir = join(root, 'bin');
  mkdirSync(binDir, { recursive: true });
  const mailLog = join(root, 'mail.jsonl');
  const bin = join(binDir, 'eln');
  writeFileSync(
    bin,
    `#!/usr/bin/env python3
import json, pathlib, sys
with pathlib.Path(${JSON.stringify(mailLog)}).open("a", encoding="utf-8") as fh:
    fh.write(json.dumps({"argv": sys.argv[1:]}) + "\\n")
`,
    'utf-8',
  );
  chmodSync(bin, 0o755);
  return { root, bin, mailLog };
}

function writeLedger(root: string, goals: Record<string, unknown>) {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }), 'utf-8');
}

describe('fleet-road.py', () => {
  test('boundary: exactly 30.0% (3/10) and 30 assignments does not alert', () => {
    const { root, bin, mailLog } = setupEnv();
    try {
      const baseMs = Date.UTC(2026, 11, 25, 6, 0, 0);
      const goals: Record<string, unknown> = {};
      for (let i = 0; i < 30; i++) {
        goals[`g-${i}`] = {
          id: `g-${i}`,
          at: new Date(baseMs - 10 * 60_000).toISOString(),
          status: i < 3 ? 'landed' : i < 10 ? 'parked' : 'running',
          ...(i < 10 ? { pr: 1000 + i, prAt: new Date(baseMs - 60 * 60_000).toISOString(), reason: 'ci-fail' } : {}),
        };
      }
      writeLedger(root, goals);
      const out = JSON.parse(
        execFileSync('python3', [SCRIPT], {
          encoding: 'utf8',
          env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_BIN: bin, FLEET_ROAD_NOW: new Date(baseMs).toISOString() },
        }),
      );
      expect(out.status).toBe('ok');
      expect(out.landingRatePct).toBe(30.0);
      expect(out.assignments1h).toBe(30);
      expect(out.notified).toBe(false);
      expect(() => readFileSync(mailLog, 'utf8')).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('concurrent processes on breach send at most one notification', async () => {
    const { root, bin, mailLog } = setupEnv();
    try {
      const baseMs = Date.UTC(2026, 11, 25, 6, 0, 0);
      const goals: Record<string, unknown> = {};
      for (let i = 0; i < 10; i++) {
        goals[`g-${i}`] = {
          id: `g-${i}`,
          at: new Date(baseMs - 10 * 60_000).toISOString(),
          status: i === 0 ? 'landed' : 'parked',
          pr: 2000 + i,
          prAt: new Date(baseMs - 30 * 60_000).toISOString(),
          ...(i > 0 ? { reason: 'gate-timeout' } : {}),
        };
      }
      writeLedger(root, goals);
      const runOne = () =>
        new Promise<number>((res, rej) => {
          const child = spawn('python3', [SCRIPT], {
            env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_BIN: bin, FLEET_ROAD_NOW: new Date(baseMs).toISOString() },
          });
          child.on('error', rej);
          child.on('close', code => res(code ?? 1));
        });
      const codes = await Promise.all([runOne(), runOne(), runOne()]);
      expect(codes).toEqual([0, 0, 0]);
      const lines = readFileSync(mailLog, 'utf8').trim().split('\n').filter(Boolean);
      expect(lines.length).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('failed notify leaves notified=false so next tick retries without losing alert', () => {
    const { root, bin } = setupEnv();
    try {
      const failBin = join(root, 'bin', 'eln-fail');
      writeFileSync(failBin, '#!/usr/bin/env python3\nimport sys\nsys.exit(1)\n', 'utf-8');
      chmodSync(failBin, 0o755);
      const baseMs = Date.UTC(2026, 11, 25, 6, 0, 0);
      const goals: Record<string, unknown> = {};
      for (let i = 0; i < 5; i++) {
        goals[`g-${i}`] = {
          id: `g-${i}`,
          at: new Date(baseMs - 10 * 60_000).toISOString(),
          status: 'parked',
          pr: 3000 + i,
          prAt: new Date(baseMs - 20 * 60_000).toISOString(),
          reason: 'host-down',
        };
      }
      writeLedger(root, goals);
      const first = JSON.parse(
        execFileSync('python3', [SCRIPT], {
          encoding: 'utf8',
          env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_BIN: failBin, FLEET_ROAD_NOW: new Date(baseMs).toISOString() },
        }),
      );
      expect(first.active).toBe(true);
      expect(first.notified).toBe(false);

      const second = JSON.parse(
        execFileSync('python3', [SCRIPT], {
          encoding: 'utf8',
          env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_BIN: bin, FLEET_ROAD_NOW: new Date(baseMs + 60_000).toISOString() },
        }),
      );
      expect(second.active).toBe(true);
      expect(second.notified).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
