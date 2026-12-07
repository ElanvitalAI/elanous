import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadTscRadiusPolicy, TSC_RADIUS_POLICY_PATH } from './live.js';

test('strict slots policy loader preserves configured fields and rejects malformed files', () => {
  const slots = loadTscRadiusPolicy(TSC_RADIUS_POLICY_PATH).slots;
  expect(slots.memReserveFrac).toBe(0.25);
  expect(slots.optionalWaitSec).toBe(30);
  expect(slots.memReserveGb).toBe(16);
  expect(slots.waitSec).toBe(600);

  const dir = mkdtempSync(join(tmpdir(), 'tsc-slots-policy-'));
  try {
    const originalDir = dirname(TSC_RADIUS_POLICY_PATH);
    for (const name of ['tsc-radius.yaml', 'tsc-radius-slots.yaml', 'tsc-radius-compiler.yaml', 'tsc-radius-dts.yaml']) {
      writeFileSync(join(dir, name), readFileSync(join(originalDir, name)));
    }
    const path = join(dir, 'tsc-radius-slots.yaml');
    const source = readFileSync(path, 'utf8');
    const load = () => loadTscRadiusPolicy(join(dir, 'tsc-radius.yaml'));
    writeFileSync(path, `${source}\noptional_wait_secs: 30\n`);
    expect(load).toThrow('unknown slots key: optional_wait_secs');
    writeFileSync(path, source.replace('mem_reserve_frac: 0.25', 'mem_reserve_frac: "0.25"'));
    expect(load).toThrow('invalid slots.mem_reserve_frac');
    writeFileSync(path, source.replace('optional_wait_sec: 30', 'optional_wait_sec: "30"'));
    expect(load).toThrow('invalid slots.optional_wait_sec');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
