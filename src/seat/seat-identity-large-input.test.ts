// FU-1A3A461E — SEAT-IDENTITY-WITHOUT-SEAT-STATE · 큰 입력 확인 (엣지: 독립적으로 미룰 수 있음).
// 판정식: 시험 우주에서 SEAT-IDENTITY-WITHOUT-SEAT-STATE에 큰 입력을 주입 → 실행 결과에서
// 좌석 상태 없이 좌석 식별 결과가 관측되면 PASS · 필수: 실행 결과에 입력 크기와 좌석 식별 결과가 남음 ·
// 실패 경로: 식별 결과가 없거나 실행이 멈추면 엣지 실패로 결과에 남음.
// 큰 입력 = (a) 아주 긴 cwd 경로 (b) 대량 seat-registry.json rows (c) 대형 메일 스냅샷 — all without a seat-state folder.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { resolveSeatIdentity, seatStateRoot, type SeatIdentity } from './seat-identity.js';
import { readSeatMailSnapshot } from '../tui/seat-mail-boot.js';

const INPUT_BYTES = 262_144; // 256 KiB — a large single input (recorded in the result line)

const record = (name: string, inputBytes: number, id: SeatIdentity | null): { name: string; inputBytes: number; result: SeatIdentity | null } => {
  const result = { name, inputBytes, result: id };
  console.log('LARGE_INPUT_RESULT ' + JSON.stringify(result));
  return result;
};

test('large cwd path (exactly 256 KiB) identifies the folder seat with no seat-state folder', () => {
  const home = '/nonexistent-home-fu-large';
  const tail = '/seats/TEST-FU-HAND-1';
  const prefix = '/x/';
  const fillerLen = INPUT_BYTES - prefix.length - tail.length;
  const cwd = prefix + 'd'.repeat(fillerLen) + tail; // plain repeat: separators shrink the filler by exactly their own count
  const id = resolveSeatIdentity({ cwd, env: {}, home });
  const res = record('cwd-256k', cwd.length, id);
  expect(res.inputBytes).toBe(INPUT_BYTES);
  expect(res.result).toEqual({ seat: 'TEST-FU-HAND-1', source: 'cwd:seats' });
  expect(existsSync(join(seatStateRoot(home), 'TEST-FU-HAND-1'))).toBe(false);
});

test('large registry (513 rows) still names the pane seat — no seat-state folder, no slowdown (p95 < 500ms)', () => {
  const home = '/nonexistent-home-fu-large';
  const rows = Array.from({ length: 512 }, (_, i) => ({ address: `TEST-FU-${String(i).padStart(3, '0')}`, target: `els:wt${i}/tt${i}/pfu${i}` }));
  const hit = rows.push({ address: 'TEST-FU-HAND-2', target: 'els:wt/tt/pfu-hit' }) - 1;
  const env = { ELANOUS_ELS_PANE: 'pfu-hit' };
  const timings: number[] = [];
  let id: SeatIdentity | null = null;
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    id = resolveSeatIdentity({ cwd: '/x/work', env, home, registry: () => rows });
    timings.push(performance.now() - t0);
  }
  const p95 = timings.sort((a, b) => a - b)[Math.floor(timings.length * 0.95)]!;
  const res = record('registry-512-rows', JSON.stringify(rows).length, id);
  expect(res.result).toEqual({ seat: 'TEST-FU-HAND-2', source: 'registry:els-pane' });
  expect(p95).toBeLessThan(500);
});

test('large mail snapshot input (512 mails × 4 KiB) — the identity result observes the seat with unread count, folder stays absent', () => {
  const root = mkdtempSync(join(tmpdir(), 'test-fu-large-mail-'));
  try {
    const home = join(root, 'home');
    const cwd = join(home, 'elanous-hq', 'seats', 'TEST-FU-HAND-3');
    const msgPath = join(root, 'messages.db');
    mkdirSync(cwd, { recursive: true });
    const store = new MsgStore(msgPath);
    try {
      for (let i = 0; i < 512; i++) store.post({ from: 'TEST-STEWARD', to: 'TEST-FU-HAND-3', kind: 'coord', body: 'fu-' + 'x'.repeat(4096) });
    } finally { store.close(); }
    const snapshot = readSeatMailSnapshot(cwd, { home, env: {}, msgPath });
    const identity = resolveSeatIdentity({ cwd, env: {}, home });
    const res = record('mail-512x4k', 512 * Buffer.byteLength('fu-' + 'x'.repeat(4096)), identity);
    expect(res.inputBytes).toBe(2_098_688);
    expect(res.result).toEqual({ seat: 'TEST-FU-HAND-3', source: 'cwd:seats' });
    expect(snapshot?.seat).toBe(identity?.seat);
    expect(snapshot?.unread).toBe(512);
    expect(existsSync(join(seatStateRoot(home), 'TEST-FU-HAND-3'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
