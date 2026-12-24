import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readResourceLedger, recordHostReadinessHeartbeat } from './resource-ledger.js';

test('identical heartbeat retry is recorded once and a changed check immediately', () => {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-idempotence-'));
  try {
    const path = join(root, 'events.jsonl');
    const h = { host: 'host-a', at: '2026-12-10T00:00:00.000Z', sshAvailable: true, maintenance: false, gateProtected: false, tools: { bun: true } };
    recordHostReadinessHeartbeat(h, path);
    recordHostReadinessHeartbeat(h, path);
    recordHostReadinessHeartbeat({ tools: { bun: true }, gateProtected: false, maintenance: false, sshAvailable: true, at: h.at, host: h.host }, path);
    expect(readResourceLedger(path)).toHaveLength(1);
    recordHostReadinessHeartbeat({ ...h, tools: { bun: false } }, path);
    expect(readResourceLedger(path)).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('late heartbeat does not write or erase a newer check', () => {
  const root = mkdtempSync(join(tmpdir(), 'heartbeat-late-'));
  try {
    const path = join(root, 'events.jsonl');
    const newer = { host: 'host-a', at: '2026-12-10T00:01:00.000Z', sshAvailable: true, maintenance: true, gateProtected: false, tools: { bun: false } };
    recordHostReadinessHeartbeat(newer, path);
    recordHostReadinessHeartbeat({ ...newer, at: '2026-12-10T00:00:00.000Z', maintenance: false, tools: { bun: true } }, path);
    expect(readResourceLedger(path)).toHaveLength(1);
    expect(readResourceLedger(path)[0]).toMatchObject({ heartbeat: { maintenance: true, tools: { bun: false } } });
    recordHostReadinessHeartbeat({ ...newer, tools: { bun: true } }, path);
    expect(readResourceLedger(path)).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
