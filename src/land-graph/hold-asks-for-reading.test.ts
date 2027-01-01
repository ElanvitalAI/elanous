// HANDS-OFF-HOLDS-END-THEMSELVES: which reasons wait for a reader. The sentences are holds of headquarters on 12-29.
import { expect, test } from 'bun:test';
import { asksForReading } from './land-graph.js';

test('a reason that names a reader waits for that reader, a reason that only names a time does not', () => {
  for (const reason of ['DIRECTOR reads it first', 'Read first: DIRECTOR — it changes a landing rule', 'vault screen · lands after #56563 and a real-app check · DIRECTOR reads',
    '가입·금고 화면 · DIRECTOR 가 읽은 뒤 풉니다', 'an old scene may see less than before; read first', 'waiting for the coordinator to read the head', 'Not before 5 January; DIRECTOR reads it first',
    'needs approval', 'DIRECTOR 가 먼저 보기로 한 PR', 'hold until verified']) expect([reason, asksForReading(reason)]).toEqual([reason, true]);
  for (const reason of ['다음 판, 04:05 에 풀림 (DIRECTOR 03:25: 고객 앱 코드는 컷까지 착지하지 않음)', 'waiting for launch window', 'scheduled maintenance', 'already in the next release', 'spread over the thread pool'])
    expect([reason, asksForReading(reason)]).toEqual([reason, false]);
});
