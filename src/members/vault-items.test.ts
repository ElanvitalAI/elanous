import { expect, test } from 'bun:test';
import sodium from 'libsodium-wrappers';
import { checkVaultItem, isVaultItemInOrder, makeVaultItem, openVaultItem, vaultItemOrder, type VaultCard } from './vault-items.js';

async function card(): Promise<VaultCard> {
  await sodium.ready;
  const recovery = sodium.crypto_box_keypair();
  const sender = sodium.crypto_sign_keypair();
  return { vault: 'vault-made-up-1', recoverySecret: recovery.privateKey, recoveryPublic: recovery.publicKey,
    senderPrivate: sender.privateKey, senderPublic: sender.publicKey };
}

test('creates and opens a write item with the wire encoding', async () => {
  const memberCard = await card();
  const item = await makeVaultItem(memberCard, { name: 'DEMO_KEY_A', value: 'DEMO_VALUE_A', epoch: 'round-a', seen: 0 });
  expect(Object.keys(item).sort()).toEqual(['ciphertext', 'deleted', 'epoch', 'kind', 'mark', 'nonce', 'prior', 'sealedKey', 'seen', 'sender', 'signature', 'v', 'vault'].sort());
  expect((await openVaultItem(memberCard, item, 'present')).value).toBe('DEMO_VALUE_A');
  expect(() => checkVaultItem({ ...item, extra: true })).toThrow('VAULT_ITEM_INVALID');
});

test('deletions and an other item open only in their declared place', async () => {
  const memberCard = await card();
  const deletion = await makeVaultItem(memberCard, { name: 'DEMO_KEY_B', deleted: true, epoch: 'round-a', seen: 0 });
  expect(await openVaultItem(memberCard, deletion, 'present')).toEqual({ name: 'DEMO_KEY_B' });
  const other = await makeVaultItem(memberCard, { name: 'DEMO_KEY_C', value: 'DEMO_VALUE_C', kind: 'other', epoch: 'round-a', seen: 0 });
  await expect(openVaultItem(memberCard, other, 'present')).rejects.toThrow('VAULT_ITEM_PLACE_INVALID');
  expect((await openVaultItem(memberCard, other, 'other')).value).toBe('DEMO_VALUE_C');
  expect((await openVaultItem(memberCard, other, 'earlier')).value).toBe('DEMO_VALUE_C');
});

test('refuses a present item signed for an earlier round under a new number', async () => {
  const memberCard = await card();
  const item = await makeVaultItem(memberCard, { name: 'DEMO_KEY_ROUND', value: 'DEMO_VALUE_ROUND', epoch: 'round-old', seen: 1 });
  await expect(openVaultItem(memberCard, item, { kind: 'present', number: 9, lastKnownNumber: 2, round: 'round-new', lastRound: 'round-new' }))
    .rejects.toThrow('VAULT_ITEM_ROUND_INVALID');
});

test('refuses altered ciphertext, sender, vault and mark', async () => {
  const memberCard = await card();
  const item = await makeVaultItem(memberCard, { name: 'DEMO_KEY_D', value: 'DEMO_VALUE_D', epoch: 'round-a', seen: 0 });
  const altered = `${item.ciphertext.slice(0, -4)}AAAA`;
  expect(() => checkVaultItem({ ...item, ciphertext: altered })).toThrow('VAULT_ITEM_INVALID');
  await expect(openVaultItem(memberCard, { ...item, sender: item.sender.slice(0, -4) + 'AAAA' }, 'present')).rejects.toThrow();
  await expect(openVaultItem(memberCard, { ...item, vault: 'vault-made-up-2' }, 'present')).rejects.toThrow('VAULT_ITEM_INVALID');
  await expect(openVaultItem(memberCard, { ...item, mark: '0'.repeat(64) }, 'present')).rejects.toThrow();
});

test('keeps the order rule pure and rejects stale observations in one round', () => {
  const base = { number: 4, seen: 2, lastKnownNumber: 2, round: 'round-a', lastRound: 'round-a' } as const;
  expect(vaultItemOrder(base)).toBe('accept');
  expect(vaultItemOrder({ ...base, number: 2 })).toBe('refuse');
  expect(vaultItemOrder({ ...base, seen: 1, lastKnownNumber: 2 })).toBe('refuse');
  expect(vaultItemOrder({ ...base, round: 'round-b' })).toBe('accept');
  expect(vaultItemOrder({ ...base, sameItem: true })).toBe('same');
  expect(isVaultItemInOrder({ ...base, sameItem: true })).toBe(true);
});

test('requires prior only for carry and rejects malformed sizes', async () => {
  const memberCard = await card();
  await expect(makeVaultItem(memberCard, { name: 'DEMO_KEY_E', value: 'DEMO_VALUE_E', prior: 1, epoch: 'round-a', seen: 0 })).rejects.toThrow('VAULT_ITEM_INPUT_INVALID');
  await expect(makeVaultItem(memberCard, { name: 'DEMO_KEY_E', value: 'DEMO_VALUE_E', kind: 'carry', epoch: 'round-a', seen: 0 })).rejects.toThrow('VAULT_ITEM_INPUT_INVALID');
  const item = await makeVaultItem(memberCard, { name: 'DEMO_KEY_F', value: 'DEMO_VALUE_F', epoch: 'round-a', seen: 0 });
  expect(() => checkVaultItem({ ...item, nonce: 'AA' })).toThrow('VAULT_ITEM_INVALID');
});
