// Pass one snapshot of live lock files from the hosts that can poll Telegram.
import { lintTelegramPollers, readTelegramPollLock } from '../src/telegram-poll-lock.js';

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error('Usage: bun scripts/telegram-poller-lint.ts <live-lock-file> [...]');
  process.exit(2);
}

const holders = paths.map(path => {
  const holder = readTelegramPollLock(path);
  if (holder) return holder;
  console.error(`Unreadable Telegram poller record: ${path}`);
  process.exit(2);
});
const violations = lintTelegramPollers(holders);
for (const { botId, holders } of violations) {
  const owners = holders.map(({ host, pid, label, startedAt }) => `${host} pid=${pid} ${label} since ${startedAt}`);
  console.error(`Telegram bot ${botId} has ${holders.length} pollers: ${owners.join(', ')}`);
}
process.exitCode = violations.length ? 1 : 0;
