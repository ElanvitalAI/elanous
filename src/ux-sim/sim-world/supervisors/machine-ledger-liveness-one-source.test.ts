/**
 * MACHINE-LEDGER-LIVENESS-ONE-SOURCE-1
 * done-when: origin/main의 실제 처리 함수에 합성 정지 이벤트를 넣은 시험이
 * 배정 차단 실패를 RED로 기록한다.
 *
 * 사실: 빌리기 그래프가 호스트를 원장 밖에서 정지해도 ready.json 은 health=ready 로 남고,
 * 작업대(readyPick)와 임대 경로(isReady)가 그 호스트를 계속 배정한다.
 * 이 시험은 그 실패를 고치지 않는다. RED 한 줄로 남긴다.
 */
import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isReady, markReady, readyPath, staleHosts } from '../../../res-graphs/burst.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const NOW = new Date('2026-12-09T05:48:00Z');
const HOST = 'aws2';

/** 원장 밖 정지. ready 행과 머신 원장에는 아무 것도 쓰지 않는다. */
function stopOutsideLedger(root: string, host: string, at: Date): void {
  const outside = join(root, 'outside-ledger.jsonl');
  appendFileSync(outside, `${JSON.stringify({ event: 'lease-stopped', host, at: at.toISOString(), recordedInMachineLedger: false })}\n`);
}

test('MACHINE-LEDGER-LIVENESS-ONE-SOURCE-1: a stop outside the ledger leaves assignment unblocked (RED)', () => {
  const root = mkdtempSync(join(tmpdir(), 'machine-ledger-red-'));
  dirs.push(root);
  mkdirSync(root, { recursive: true });
  markReady(root, HOST, 'ready', 'verified before the outside stop', new Date(NOW.getTime() - 60_000));

  stopOutsideLedger(root, HOST, NOW);

  const stillReady = isReady(root, HOST, 7, NOW);
  // readyPick only starts a host that staleHosts names. A fresh ready row is not stale, so the desk keeps assigning it.
  const stale = staleHosts(root, [HOST], 7, NOW).map((row) => row.host);
  const assignmentBlocked = !stillReady && stale.includes(HOST);

  const red = {
    verdict: 'RED' as const,
    cell: 'MACHINE-LEDGER-LIVENESS-ONE-SOURCE-1',
    host: HOST,
    stop: 'lease-stopped outside the machine ledger',
    readyFile: readyPath(root),
    isReady: stillReady,
    staleHosts: stale,
    assignmentBlocked,
    failure: 'assignment-block-missed',
  };
  // isReady and staleHosts on origin/main read only ready.json. The outside stop never reaches them.
  expect(red.verdict).toBe('RED');
  expect(red.failure).toBe('assignment-block-missed');
  expect(assignmentBlocked).toBe(false);
  expect(stillReady).toBe(true);
  expect(stale).not.toContain(HOST);
});
