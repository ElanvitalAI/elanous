// HUMAN-INPUT-FIRST (대표 P0 11-30) — the four edges: boot window · auto turn · turn boundary (person 2 + machine 3) ·
// Ctrl+Enter — plus the 11:54 loss (in-place restart dropped two queued person lines).
// Expectations are literals (rule 11): no product constant or render function builds an expected value.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KeyStreamParser } from '../tui.js';
import { createNextTuiQueue } from './core/queue.js';
import { nextDoorOpener } from './turn-events/door-wire.js';
import { bootGuardHolds, isInterruptSubmitKey, readHumanInputFirstPolicy, personQueueFile, personQueueLeftReason, takePersonQueue, writePersonQueue } from './human-input-first.js';

const dirs: string[] = [];
const tempRoot = (): string => { const dir = mkdtempSync(join(tmpdir(), 'human-first-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const quiet = { log: () => {}, turnLifeLog: () => {} };

test('boot window: right after ready the person line is held off the auto turn (SEAT-NOTICE-BOOT-RACE kept)', () => {
  expect(bootGuardHolds({ personTurnStarted: false, turnCompletedSinceBoot: false, guardMs: 20_000, readyAt: 1_000, now: 1_000 + 5_000 })).toBe(true);
  expect(bootGuardHolds({ personTurnStarted: false, turnCompletedSinceBoot: false, guardMs: 20_000, readyAt: 1_000, now: 1_000 + 19_999 })).toBe(true);
});

test('after the boot window an auto turn takes the person line as a steer (live 11:51 · 3 min wait)', () => {
  // no own person turn since the restart, the first auto turn still running, 3 minutes after ready
  expect(bootGuardHolds({ personTurnStarted: false, turnCompletedSinceBoot: false, guardMs: 20_000, readyAt: 1_000, now: 1_000 + 180_000 })).toBe(false);
  // any finished turn ends the window, however early
  expect(bootGuardHolds({ personTurnStarted: false, turnCompletedSinceBoot: true, guardMs: 20_000, readyAt: 1_000, now: 1_000 + 2_000 })).toBe(false);
  // a person turn (existing behaviour: steer)
  expect(bootGuardHolds({ personTurnStarted: true, turnCompletedSinceBoot: false, guardMs: 20_000, readyAt: 1_000, now: 1_000 + 2_000 })).toBe(false);
});

test('the boot window comes from the policy YAML; an unreadable value means no hold (person-first on failure)', () => {
  const root = tempRoot();
  const good = join(root, 'good.yaml');
  writeFileSync(good, 'version: 1\nbootGuardSeconds: 7\n');
  expect(readHumanInputFirstPolicy(good).bootGuardMs).toBe(7000);
  const bad = join(root, 'bad.yaml');
  writeFileSync(bad, 'version: 1\nbootGuardSeconds: soon\n');
  expect(readHumanInputFirstPolicy(bad).bootGuardMs).toBe(0);
  expect(readHumanInputFirstPolicy(join(root, 'missing.yaml')).bootGuardMs).toBe(0);
});

test('turn boundary: 2 waiting person lines + 3 machine notices → the next turn is the 2 person lines, verbatim, one turn', () => {
  const queue = createNextTuiQueue(quiet);
  queue.enqueueNotice('[pulse] digest', 'seat-mail');
  queue.enqueue('첫 번째 질문입니다 왜 안 들어가죠');
  queue.enqueueNotice('✋ #221018 old hand', 'seat-mail');
  queue.enqueue('두 번째 질문 · 지금 대답해 주세요');
  queue.enqueueNotice('scheduled wake w1247', 'scheduled-wake');
  expect(nextDoorOpener({ headKind: queue.peekActionableKind(), hasHeldNotice: true })).toBe('person');
  const head = queue.dequeueActionable();
  expect(head.kind).toBe('submit');
  if (head.kind !== 'submit') return;
  expect(head.itemKind).toBe('user');
  const followers = queue.takePersonChatFollowers();
  expect([head.text, ...followers.map((item) => item.text)]).toEqual(['첫 번째 질문입니다 왜 안 들어가죠', '두 번째 질문 · 지금 대답해 주세요']);
  expect(queue.items.map((item) => item.kind)).toEqual(['notice', 'notice', 'notice']);
});

test('a command line keeps its own turn — never bundled with chat lines', () => {
  const queue = createNextTuiQueue(quiet);
  queue.enqueue('지금 상태 알려줘');
  queue.enqueue('/model deep');
  queue.dequeueActionable();
  expect(queue.takePersonChatFollowers()).toEqual([]);
  expect(queue.items.map((item) => item.text)).toEqual(['/model deep']);
});

test('11:54 loss: an in-place restart (same pid · same session) gets both waiting person lines back, then they open the next turn', () => {
  const root = tempRoot();
  const path = personQueueFile(root, 43940);
  expect(path).toBe(join(root, 'tui-person-queue', '43940.json'));
  // old image: two lines waiting behind an auto turn
  writePersonQueue(path, 'ba96b535', ['첫 줄 원문', '둘째 줄 원문']);
  // new image (execve): a boot-wake replays machine mail first; the restored person lines still lead
  const queue = createNextTuiQueue(quiet);
  queue.enqueueNotice('✋ #221018 replayed', 'seat-mail');
  queue.enqueueNotice('#231445 replayed', 'seat-mail');
  for (const text of takePersonQueue(path, 'ba96b535')) queue.enqueue(text);
  expect(existsSync(path)).toBe(false);
  expect(queue.peekActionableKind()).toBe('user');
  const head = queue.dequeueActionable();
  if (head.kind !== 'submit') throw new Error('no handoff');
  expect([head.text, ...queue.takePersonChatFollowers().map((item) => item.text)]).toEqual(['첫 줄 원문', '둘째 줄 원문']);
});

test('the mirror never crosses sessions and an empty mirror removes the file', () => {
  const root = tempRoot();
  const path = personQueueFile(root, 7);
  writePersonQueue(path, 'session-a', ['남은 줄']);
  expect(takePersonQueue(path, 'session-b')).toEqual([]);
  writePersonQueue(path, 'session-a', ['남은 줄']);
  writePersonQueue(path, 'session-a', []);
  expect(existsSync(path)).toBe(false);
  expect(takePersonQueue(path, 'session-a')).toEqual([]);
});

test('person-queue-left reasons: sent · cancel reason', () => {
  const queue = createNextTuiQueue(quiet);
  const left: string[] = [];
  queue.onTransition((item) => { if (item.kind === 'user' && item.status !== 'queued') left.push(personQueueLeftReason(item)); });
  const a = queue.enqueue('보낼 줄');
  queue.enqueue('지울 줄');
  queue.dequeueActionable();
  queue.cancel(queue.items[0]!.id, 'user');
  expect(a.text).toBe('보낼 줄');
  expect(left).toEqual(['sent', 'user']);
});

test('Ctrl+Enter / Alt+Enter keys: kitty CSI-u and modifyOtherKeys interrupt; Enter · Shift+Enter · legacy ESC CR do not', () => {
  const key = (bytes: string) => new KeyStreamParser().push(bytes)[0]!;
  expect(isInterruptSubmitKey(key('\x1b[13;5u'))).toBe(true); // kitty Ctrl+Enter
  expect(isInterruptSubmitKey(key('\x1b[13;3u'))).toBe(true); // kitty Alt+Enter
  expect(isInterruptSubmitKey(key('\x1b[27;5;13~'))).toBe(true); // xterm modifyOtherKeys Ctrl+Enter
  expect(isInterruptSubmitKey(key('\r'))).toBe(false); // Enter (legacy Ctrl+Enter is this byte too)
  expect(isInterruptSubmitKey(key('\x1b[13;2u'))).toBe(false); // Shift+Enter = newline
  expect(isInterruptSubmitKey(key('\x1b\r'))).toBe(false); // legacy Alt/Shift+Enter = newline
});
