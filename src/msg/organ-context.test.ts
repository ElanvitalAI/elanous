/** Mail to an organ becomes one bus line instead of a stored mail. When that line cannot be written the sender must be told,
 *  nothing may be left half done, and sending again must give exactly one. Real CLI, real gate, real bus and mail store. */
import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMsgCommands } from '../cli/msg-cli.js';
import { AddedLines } from '../context-bus/tail.js';
import { readBus } from '../op-context-bus/bus.js';
import { MsgStore } from './msg-store.js';

test('a bus that cannot be used fails the post with nothing stored; sending again stores it once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'organ-bus-')); mkdirSync(join(root, 'msg'));
  const db = join(root, 'msg', 'messages.db');
  const post = async (options: string[], body: string) => {
    const cli = new Command(); const said: string[] = []; let rc = 0;
    registerMsgCommands(cli, {
      openStore: () => new MsgStore(db), callerSeat: () => 'OP', registerLogSink: async () => {}, readStdin: async () => '', saveAckDigest: async () => {},
      wake: async (address, msgId) => ({ wake: 'none', source: 'unresolved', address, msgId, result: 'skipped-test-universe' }),
      out: { log: (l) => said.push(l), error: (l) => said.push(l) }, setExitCode: (c) => { rc = c; },
    });
    await cli.parseAsync(['msg', 'post', '--from', 'OP', '--to', 'GUARDIAN', ...options, '--body', body], { from: 'user' });
    return { rc, said: said.join('\n') };
  };
  const mails = () => { const s = new MsgStore(db); try { return s.unreadCount('GUARDIAN'); } finally { s.close(); } };
  const lines = (body: string) => readBus(root, 'GRD').filter((i) => i.body === body).length;
  try {
    expect((await post(['--kind', 'info'], 'before')).rc).toBe(0);
    for (const [options, body, ok] of [[['--kind', 'info'], 'Capacity is short.', 0], [['--intent', 'request'], 'Add capacity through a door.', 2]] as const) {
      const spy = spyOn(AddedLines.prototype, 'read').mockImplementation(() => { throw new Error('EIO: bus unreadable'); });
      const failed = await post([...options], body).finally(() => spy.mockRestore());
      expect(failed.rc).toBe(2); expect(failed.said).toContain('EIO');
      expect([lines(body), mails()]).toEqual([0, 0]);
      const again = await post([...options], body);
      expect(again.rc).toBe(ok); expect([lines(body), mails()]).toEqual([1, 0]);
    }
    expect(lines('before')).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
