import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endActions, handleActions } from './actions.js';

test('handleActions rejects oversized body without content-length header', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-api-'));
  try {
    // source: #64554 (above BODY_MAX 65_536 in src/nexus/api/actions.ts)
    const oversized = JSON.stringify({ action: 'keep', with: { text: 'a'.repeat(66_000) } });
    const res = await handleActions(
      new Request('http://phone/v1/actions/run', { method: 'POST', body: oversized }),
      { root, work: () => '' },
      { inside: async () => Response.json({}), runs: () => 0 },
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'too-long' });
  } finally {
    endActions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('handleActions handles invalid JSON, valid status action, and GET list', async () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-api-'));
  try {
    const bad = await handleActions(
      new Request('http://phone/v1/actions/run', { method: 'POST', body: '{not-json' }),
      { root, work: () => '' },
      { inside: async () => Response.json({}), runs: () => 0 },
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad-action' });

    const ok = await handleActions(
      new Request('http://phone/v1/actions/run', {
        method: 'POST',
        headers: { 'accept-language': 'en' },
        body: JSON.stringify({ action: 'status' }),
      }),
      { root, work: () => '' },
      { inside: async () => Response.json({}), runs: () => 2 },
    );
    expect(ok.status).toBe(200);
    const okBody = await ok.json() as { ok: boolean; said: string };
    expect(okBody.ok).toBe(true);
    expect(okBody.said).toContain('2 running');

    const listed = await handleActions(
      new Request('http://phone/v1/actions'),
      { root, work: () => '' },
      { inside: async () => Response.json({}), runs: () => 0 },
    );
    expect(listed.status).toBe(200);
    const listBody = await listed.json() as { actions: { id: string }[] };
    expect(listBody.actions.some((one) => one.id === 'next-meeting')).toBe(true);
  } finally {
    endActions();
    rmSync(root, { recursive: true, force: true });
  }
});
