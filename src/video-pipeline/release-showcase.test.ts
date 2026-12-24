import { expect, test } from 'bun:test';
import { sendPrivateDraft, sendPrivateMessage, sendShowcaseLink } from './telegram-video-sender.js';
import { releaseShowcase } from '../../scripts/release-loop/release-showcase.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('draft and budget card use the private destination, with protected content', async () => {
  const root = mkdtempSync(join(tmpdir(), 'private-draft-'));
  try {
    const file = join(root, 'draft.mp4'); writeFileSync(file, 'film');
    const env = { TELEGRAM_API_BASE: 'https://example.invalid', TELEGRAM_OP_BOT_TOKEN: 'fixture', TELEGRAM_OP_CHAT_ID: '123' };
    const bodies: unknown[] = [];
    const request = async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init?.body)));
      return Response.json({ ok: true, result: { message_id: 1 } });
    };
    await sendPrivateMessage('Draft started · $0.00 of $2.00', env, request);
    await sendPrivateDraft(file, 'Draft ready', env, request);
    expect(bodies[0]).toMatchObject({ chat_id: '123', protect_content: true });
    expect(bodies[1]).toMatchObject({ chat_id: '123', protect_content: 'true', caption: 'Draft ready' });
    await expect(sendPrivateDraft(file, 'Draft', { ...env, TELEGRAM_OP_CHAT_ID: '-1' }, request)).rejects.toThrow('Private delivery unavailable');
    expect(bodies).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('private showcase message includes the actual film details and disables previews', async () => {
  let body: Record<string, unknown> | undefined;
  const request = async (_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
  };
  await sendShowcaseLink('https://example.invalid/film', {
    TELEGRAM_API_BASE: 'https://example.invalid', TELEGRAM_OP_BOT_TOKEN: 'fixture', TELEGRAM_OP_CHAT_ID: '123',
  }, request, { title: 'Release 1.2.3', durationSeconds: 30, costUsd: 0.25 });
  expect(body).toEqual({ chat_id: '123', text: 'Release 1.2.3\n30s · Review $0.25\nhttps://example.invalid/film',
    protect_content: true, link_preview_options: { is_disabled: true } });
});

test('the release caller sends film metadata from its actual render and review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'showcase-delivery-'));
  const sent: unknown[] = [];
  try {
    const result = await releaseShowcase({
      input: { version: '1.2.3', previousVersion: '1.2.2' },
      outputs: { publish: { outcome: 'ok', tag: 'v1.2.3', showcaseFeatures: ['A real feature'] } },
    }, {
      root,
      encode: () => Buffer.from('0000ftypmdat'),
      store: async () => 'https://[::1]/film?private=token',
      send: async (link, details) => { sent.push({ link, details }); },
      review: {
        measure: async () => [],
        perceiveAv: async ({ meter }) => ({ cards: [], flagged: [], complete: true,
          audioSupported: true, costUsd: 0, budgetDowngraded: false, meter }),
      },
    });
    expect(result.videos).toBe(1);
    expect(result.link).toBe('https://[::1]/film');
    expect(sent).toEqual([{ link: 'https://[::1]/film?private=token',
      details: { title: 'Release 1.2.3', durationSeconds: 30, costUsd: 0 } }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
