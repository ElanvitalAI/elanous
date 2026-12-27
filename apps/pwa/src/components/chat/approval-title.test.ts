import { expect, test } from 'bun:test';
import { approvalTitle } from './approval-title';

const words = ((text: string) => text) as never;

test('the window names the server of a tool in every form its name arrives in', () => {
  for (const name of ['flower_shop__send_order', 'flower_shop.send_order', 'mcp__flower_shop__send_order']) {
    expect(approvalTitle(name, true, words)).toEqual({ label: name, unknown: false, described: false, server: 'flower_shop' });
  }
  // A dot ends the server's name, also when that name holds two underscores.
  expect(approvalTitle('flower__shop.send_order', true, words).server).toBe('flower__shop');
  expect(approvalTitle('send_order', true, words).server).toBeUndefined();
});
