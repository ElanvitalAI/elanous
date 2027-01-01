import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLaunchRequestDoor } from './launch-gate.js';

test('a missing-row receipt may reopen only once across door instances', () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-row-once-'));
  try {
    const deps = { root, admission: { holdFile: join(root, 'hold') }, readFleetRows: () => [] };
    const first = openLaunchRequestDoor(deps);
    const id = first.requestId('synthetic missing goal');
    expect(first.consume(id).status).toBe('consumed');
    const retry = first.claim!(id);
    expect(retry.status).toBe('claimed');
    if (retry.status === 'claimed') retry.release();
    const restarted = openLaunchRequestDoor(deps);
    expect(restarted.claim!(id).status).toBe('refused');
    const reopened = restarted.rows(id).filter(row => row.event === 'reopened-no-start');
    expect(reopened).toHaveLength(1);
    expect(reopened[0]!.reason).toBe('no fleet rows for request; retrying the accepted request');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('releasing an old claim twice cannot remove a newer claim', () => {
  const root = mkdtempSync(join(tmpdir(), 'claim-release-once-'));
  try {
    const deps = { root, admission: { holdFile: join(root, 'hold') }, readFleetRows: () => [] };
    const firstDoor = openLaunchRequestDoor(deps);
    const id = firstDoor.requestId('synthetic fresh goal');
    const first = firstDoor.claim!(id);
    expect(first.status).toBe('claimed');
    if (first.status !== 'claimed') throw new Error('first claim refused');
    first.release();
    const second = openLaunchRequestDoor(deps).claim!(id);
    expect(second.status).toBe('claimed');
    if (second.status !== 'claimed') throw new Error('second claim refused');
    first.release();
    const third = openLaunchRequestDoor(deps).claim!(id);
    expect(third.status).toBe('refused');
    if (third.status === 'claimed' || third.status === 'forced') third.release();
    second.release();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a truncated ledger refuses reopening without appending to the broken line', () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-row-truncated-'));
  try {
    const door = openLaunchRequestDoor({ root, admission: { holdFile: join(root, 'hold') }, readFleetRows: () => [] });
    const id = door.requestId('synthetic missing goal');
    expect(door.consume(id).status).toBe('consumed');
    const path = join(root, 'launch-requests', `${new Date().toISOString().slice(0, 10)}.jsonl`);
    const truncated = readFileSync(path, 'utf8').trimEnd();
    writeFileSync(path, truncated);
    expect(door.claim!(id).status).toBe('refused');
    expect(readFileSync(path, 'utf8')).toBe(truncated);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an unreadable request ledger refuses reopening rather than spending a retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'missing-row-broken-'));
  try {
    const door = openLaunchRequestDoor({ root, admission: { holdFile: join(root, 'hold') }, readFleetRows: () => [] });
    const id = door.requestId('synthetic missing goal');
    expect(door.consume(id).status).toBe('consumed');
    writeFileSync(join(root, 'launch-requests', `${new Date().toISOString().slice(0, 10)}.jsonl`), '{broken\n');
    expect(door.claim!(id).status).toBe('refused');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
