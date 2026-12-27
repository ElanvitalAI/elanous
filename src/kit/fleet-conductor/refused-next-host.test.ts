import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, runConductorNode } from './graph-nodes.js';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';

test('a refused launch moves to another host in the same pass without a duplicate on the next pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refused-next-'));
  try {
    const calls: string[] = [];
    const r = rig(join(root, 'conductor'), 'REFUSED-NEXT', () => false, {
      launch: host => { calls.push(host); return host === 'first' ? { ok: false, detail: 'no slots' } : { ok: true, detail: 'started' }; },
    });
    r.hosts = ['first', 'second'];
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    const result = await runConductorNode('place', d);
    expect(result.outcome).toBe('placed');
    expect(calls).toEqual(['first', 'second']);
    expect(readLedger(d).goals['REFUSED-NEXT']?.host).toBe('second');
    await runConductorNode('place', d);
    expect(calls).toEqual(['first', 'second']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('exhausted hosts report refusal rather than a successful placement', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refused-all-'));
  try {
    const calls: string[] = [];
    const r = rig(join(root, 'conductor'), 'REFUSED-ALL', () => false, {
      launch: host => { calls.push(host); return { ok: false, detail: 'no slots' }; },
    });
    r.hosts = ['first', 'second'];
    const d = r.d(new Date('2026-12-23T00:00:00Z'));
    const result = await runConductorNode('place', d);
    expect(result.outcome).toBe('refused');
    expect(calls).toEqual(['first', 'second']);
    expect(readLedger(d).goals['REFUSED-ALL']?.status).not.toBe('placed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
