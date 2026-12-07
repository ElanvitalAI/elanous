import { expect, test } from 'bun:test';
import { verify } from 'node:crypto';
import { proveDesktopUpdateSigning } from './desktop-update-signing.js';

test('issues a vault key and independently verifies its signed synthetic update pointer', async () => {
  const secrets = new Map<string, string>();
  const vault = {
    get: async (id: string) => secrets.get(id),
    set: async (id: string, key: string) => { secrets.set(id, key); },
  };
  const receipt = await proveDesktopUpdateSigning(vault);
  expect([...secrets.keys()]).toEqual([receipt.secretId]);
  expect(receipt.verified).toBe(true);
  expect(JSON.stringify(receipt)).not.toContain(secrets.get(receipt.secretId)!);

  const { channels, kid, published_at, v, signature } = receipt.manifest;
  const check = (version: string) => verify(
    null,
    Buffer.from(JSON.stringify({ channels: { dev: { version } }, kid, published_at, v })),
    receipt.publicKey,
    Buffer.from(signature, 'base64'),
  );
  expect(check(channels.dev.version)).toBe(true);
  expect(check('99.0.0')).toBe(false);
  expect(await proveDesktopUpdateSigning(vault, receipt.secretId)).toEqual(receipt);
  expect(secrets.size).toBe(1);
});
