import { expect, test } from 'bun:test';
import { sendShowcaseLink } from './telegram-video-sender.js';

const env = { TELEGRAM_API_BASE: 'https://transport.invalid', TELEGRAM_OP_BOT_TOKEN: 'fixture', TELEGRAM_OP_CHAT_ID: '123' };
const link = 'https://storage.invalid/private?token=fixture';

test('private showcase delivery requires an acknowledged message id', async () => {
  const calls: unknown[] = [];
  await sendShowcaseLink(link, env, async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { message_id: 7 } });
  });
  expect(calls).toEqual([{ chat_id: '123', text: link, protect_content: true, link_preview_options: { is_disabled: true } }]);
  for (const body of [{ ok: true }, { ok: true, result: { message_id: 0 } }, { ok: false, result: { message_id: 7 } }]) {
    await expect(sendShowcaseLink(link, env, async () => Response.json(body))).rejects.toThrow('Private delivery was not confirmed');
  }
  await expect(sendShowcaseLink(link, env, async () => new Response('', { status: 503 }))).rejects.toThrow('Private delivery failed');
  await expect(sendShowcaseLink(link, env, async () => { throw new Error('timeout'); })).rejects.toThrow('timeout');
});
