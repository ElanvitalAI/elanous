import { describe, expect, test } from 'bun:test';
import { ptySnapshotOutcome, ptySnapshotReplacement } from './pty-snapshot';

describe('PTY one-shot snapshot (stream fallback)', () => {
  test('success replaces the viewport; the PTY ending or a denial stops further reads', () => {
    expect(ptySnapshotOutcome({ status: 'success', screen: 'ok' })).toEqual({ screen: '\x1b[H\x1b[2Jok', message: null, stopped: false });
    expect(ptySnapshotOutcome({ status: 'unknown-pty' })).toEqual({ screen: null, message: 'PTY 가 끝났습니다', stopped: true });
    expect(ptySnapshotOutcome({ status: 'denied', reason: '권한 거부' })).toEqual({ screen: null, message: '권한 거부', stopped: true });
  });
  test('unreachable owner, failures and network errors keep their own reason and allow a later read', () => {
    expect(ptySnapshotOutcome({ status: 'owner-unreachable' })).toEqual({ screen: null, message: '소유 프로세스에 닿지 않습니다', stopped: false });
    expect(ptySnapshotOutcome({ status: 'failed', reason: 'snapshot failed' })).toEqual({ screen: null, message: 'snapshot failed', stopped: false });
    expect(ptySnapshotOutcome(null)).toEqual({ screen: null, message: '화면 조회에 실패했습니다', stopped: false });
  });
  test('snapshot replaces the viewport including ANSI SGR', () => {
    expect(ptySnapshotReplacement('\x1b[31mred')).toBe('\x1b[H\x1b[2J\x1b[31mred');
    // 2026-09-27 실물: 소유 프로세스 스냅샷의 메타 머리줄을 떼고, LF 를 CRLF 로(안 그러면 줄이 계단처럼 밀린다).
    expect(ptySnapshotReplacement('[screen 100x30 cursor=(row 29, col 0, visible true)]\na\nb')).toBe('\x1b[H\x1b[2Ja\r\nb');
    expect(ptySnapshotReplacement('a\r\nb')).toBe('\x1b[H\x1b[2Ja\r\nb');
  });
});
