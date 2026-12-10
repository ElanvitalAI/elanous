// ELANOUS-BROWSER-EXT-ACCOUNT-8-1 — membership specification for panel-triggered «Share as a page» (member-publish):
// explicit consent every run, Stop honored, and live vault-fill / account-pairing receipts required before publish.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorldBridge } from './bridge.js';
import { parseWorldPolicy } from './policy.js';
import type { WorldPorts } from './bridge.js';

const now = () => new Date('2026-12-08T09:00:00Z');
const handle = 'simshare';
const page = { url: 'https://page.example.test/report', title: 'Report', page: 'Synthetic public page text.' };
const request = { verb: 'member-publish', ctx: { ...page, input: handle } };

function makeBridge(ports: Partial<WorldPorts> & Pick<WorldPorts, 'callTool' | 'listTools' | 'runCli' | 'runLocal'>): WorldBridge {
  const root = mkdtempSync(join(tmpdir(), 'member-publish-verifier-'));
  return new WorldBridge({
    policy: parseWorldPolicy(), configDir: root, home: root, surface: 'companion', now,
    log: () => {}, ports: ports as WorldPorts,
  });
}

test('Share as a page requires explicit consent, honors Stop, and rejects missing live receipts', async () => {
  let stopped = false;
  let receipts = { accountPairing: false, vaultFill: false };
  const publishCalls: Array<{ handle: string; text: string }> = [];
  const bridge = makeBridge({
    publishMemberPage: async (r) => { publishCalls.push(r); return { ok: true, text: 'https://publisher.example.test/synthetic-page' }; },
    stopped: () => stopped,
    memberPublishReceipts: async () => receipts,
    listTools: async () => [], callTool: async () => ({ ok: false, text: 'unused' }), runCli: async () => ({ ok: false, text: 'unused' }), runLocal: async () => ({ ok: false, text: 'unused' }),
  });

  // 1 — no consent yet: the panel question comes back, nothing published.
  const pending = await bridge.run(request);
  expect(pending.status).toBe('needs-consent');

  // 2 — consent given but no receipts at all: refused before the publisher port.
  const noReceipts = await bridge.run({ ...request, confirmed: true });
  expect(noReceipts.status).toBe('failed');
  if (noReceipts.status === 'failed') {
    expect(noReceipts.receipt.code).toBe('missing-receipt');
    expect(noReceipts.text).toContain('account pairing');
    expect(noReceipts.text).toContain('vault fill');
  }
  expect(publishCalls.length).toBe(0);

  // 3 — pairing receipt present, vault fill still missing.
  receipts = { accountPairing: true, vaultFill: false };
  const noVaultFill = await bridge.run({ ...request, confirmed: true });
  expect(noVaultFill.status).toBe('failed');
  if (noVaultFill.status === 'failed') {
    expect(noVaultFill.receipt.code).toBe('missing-receipt');
    expect(noVaultFill.text).toContain('vault fill');
  }
  expect(publishCalls.length).toBe(0);

  // 4 — both receipts live but Stop is pressed: refused, nothing published.
  receipts = { accountPairing: true, vaultFill: true };
  stopped = true;
  const stoppedOut = await bridge.run({ ...request, confirmed: true });
  expect(stoppedOut.status).toBe('failed');
  if (stoppedOut.status === 'failed') {
    expect(stoppedOut.receipt.code).toBe('stopped');
    expect(stoppedOut.text).toContain('Stop is active');
  }
  expect(publishCalls.length).toBe(0);

  // 5 — receipts live, Stop released, consent confirmed: exactly one publish.
  stopped = false;
  const ok = await bridge.run({ ...request, confirmed: true });
  expect(ok.status).toBe('ok');
  expect(publishCalls.length).toBe(1);
  expect(publishCalls[0]).toEqual({ handle, text: page.page });

  // 6 — the next run asks again: consent is per-run (each), never remembered.
  const again = await bridge.run(request);
  expect(again.status).toBe('needs-consent');
  expect(publishCalls.length).toBe(1);
});

test('a surface without receipt tracking keeps the previous behavior (consent still required)', async () => {
  const publishCalls: Array<{ handle: string; text: string }> = [];
  const bridge = makeBridge({
    publishMemberPage: async (r) => { publishCalls.push(r); return { ok: true, text: 'https://publisher.example.test/synthetic-page' }; },
    listTools: async () => [], callTool: async () => ({ ok: false, text: 'unused' }), runCli: async () => ({ ok: false, text: 'unused' }), runLocal: async () => ({ ok: false, text: 'unused' }),
  });
  const out = await bridge.run({ ...request, confirmed: true });
  expect(out.status).toBe('ok');
  expect(publishCalls.length).toBe(1);
});
