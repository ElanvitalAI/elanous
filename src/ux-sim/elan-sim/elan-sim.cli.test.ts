import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simCli } from '../in-process-cli.js';

describe('ELAN-SIM-M0 · CLI `eln sim elan`', () => {
  // R-LIVE10: the one test door for CLI calls (spawn = the real exit code · isolated state root)
  const cli = async (...args: string[]) => {
    const r = await simCli(['sim', 'elan', ...args], { mode: 'spawn', allowPaths: [['sim', 'elan']], timeoutMs: 60_000 });
    return { rc: r.exitCode, out: r.stdout, err: r.stderr };
  };
  test('brd (all registered) → exit 0 · last line counts', async () => {
    const r = await cli('brd');
    expect(r.rc).toBe(0);
    expect(r.out.trim().split('\n').at(-1)).toBe('장면 3 · 통과 3 · 실패 0 · 미지원/오류 0');
  }, 60_000);
  test('organ scene resolves by id and reports the completed package', async () => {
    const r = await cli('organ:event-prep', '--scene', 'ELAN-SIM-BIND-ORGAN', '--json');
    expect(r.rc).toBe(0);
    const receipts = JSON.parse(r.out);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ scene: 'ELAN-SIM-BIND-ORGAN', kind: 'organTick', verdict: 'pass' });
    expect(receipts[0].ticks.at(-1)).toMatchObject({
      judgement: 'memory.saved', kpi: { name: 'unitsDone', value: 3, ok: true },
    });
  }, 60_000);
  test('--json → receipts · an unknown agent → exit 2', async () => {
    const r = await cli('dsp', '--scene', 'DSP-LINT-REFUSED', '--json');
    expect(r.rc).toBe(0);
    expect((JSON.parse(r.out) as Array<{ schema: string; verdict: string }>).map(x => [x.schema, x.verdict])).toEqual([['elan-sim-receipt@1', 'pass']]);
    expect((await cli('no-such-elan')).rc).toBe(2);
    const traversal = await cli('organ:../event-prep');
    expect(traversal.rc).toBe(2);
    expect(traversal.err).toContain('invalid agent-id: organ:../event-prep');
    const bad = join(tmpdir(), `elan-sim-bad-${process.pid}.yaml`);
    writeFileSync(bad, 'schema: elan-sim-scene@1\nid: BAD-1\nagent: brd\nstart: "2026-12-12T00:00:00Z"\noverlay: { replace: [null] }\nexpect: [{ kind: acted }]\n');
    const r2 = await cli('brd', '--scene', bad);
    expect(r2.rc).toBe(2);
    expect(r2.out).toContain(`✗ ${bad.split('/').pop()} — 장면 거절: ${bad.split('/').pop()}: overlay.replace must be a list of {from, to} strings`);
    rmSync(bad, { force: true });
  }, 60_000);
});
