// VAULT-ITEM-SYNC — partial proof against the shipped service, not its superseded #58547 API.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createSecretSyncService, type SecretSyncWire } from '../../../cli/secret-sync-service.js';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair } from '../../../members/backup-crypto.js';
import { vaultNameMark, type VaultCard, type VaultItemRow, type VaultOtherRow } from '../../../members/vault-items.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MISSING = 'section 9 scenarios 1-13 are not fully measured';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VAULT-ITEM-SYNC',
  title: 'Two computers synchronize independent vault keys through the shipped service',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'vault-item-sync');
    mkdirSync(root, { recursive: true });
    const recovery = await createBackupRecoveryKeyPair();
    const sender = await createBackupSenderKeyPair();
    const card: VaultCard = { vault: '00000000-0000-4000-8000-000000000001', recoverySecret: recovery.secretKey,
      recoveryPublic: recovery.publicKey, senderPrivate: sender.privateKey, senderPublic: sender.publicKey };
    const epoch = { id: 'round-one', at: '2026-12-28T00:00:00.000Z' };
    const rows = new Map<string, VaultItemRow>();
    const others: VaultOtherRow[] = [];
    let number = 0;
    let corruptMark: string | undefined;
    let offline = false;
    let writeOffline = false;
    let writes = 0;
    const door: SecretSyncWire = {
      async pull() {
        if (offline) throw new Error('line-down');
        return { epoch, number, forgotBefore: 0, moved: { envelope: 1, at: epoch.at }, items: [...rows.values()].map(row => row.item.mark === corruptMark
          ? { ...row, item: { ...row.item, signature: 'broken' } } : row), others: [...others], more: false };
      },
      async write({ item }) {
        if (writeOffline) throw new Error('write-down');
        const current = rows.get(item.mark);
        if ((current?.number ?? 0) > item.seen) return { error: 'vault-changed' as const, epoch, current };
        number++; writes++;
        rows.set(item.mark, { item, number, at: epoch.at, computer: { id: 'fake-server', name: 'computer' } });
        return { epoch, number };
      },
      async other({ item }) {
        const id = `other-${others.length + 1}`;
        others.push({ id, item, number, at: epoch.at, computer: { id: 'fake-server', name: 'computer' } });
        return { epoch, id };
      },
      async choose() { throw new Error('unexpected-choose'); },
      async set() { throw new Error('unexpected-set'); },
      async history() { return { epoch, earlier: [] }; },
      async wait() { return { number }; },
      async moved() { return { ok: true }; },
    };
    function computer(id: string, initial: Record<string, string>) {
      const keys = new Map(Object.entries(initial));
      const local = { async list() { return [...keys.keys()]; }, async get(name: string) { return keys.get(name); },
        async set(name: string, value: string) { keys.set(name, value); }, async remove(name: string) { keys.delete(name); } };
      const service = createSecretSyncService({ card, identityFile: join(root, id), computer: { id, name: id }, door, local,
        envelope: async () => null, now: () => new Date('2026-12-28T00:00:00.000Z') });
      return { keys, service };
    }
    const a = computer('a', { EXA_API_KEY: 'value-a' });
    const b = computer('b', {});
    const checks: string[] = [];
    function check(name: string, ok: boolean) { ctx.recorder.event('vault-item-sync.check', { name, ok }); if (!ok) checks.push(name); }
    const first = await a.service.sync();
    check('publish', first.state === 'synced' && first.sent === 1 && rows.size === 1);
    const second = await b.service.sync();
    check('second-computer', second.state === 'synced' && b.keys.get('EXA_API_KEY') === 'value-a');
    b.keys.set('FIRECRAWL_API_KEY', 'value-b');
    const another = await b.service.sync(['FIRECRAWL_API_KEY']);
    check('independent-key', another.state === 'synced' && another.sent === 1 && rows.size === 2);
    await a.service.sync();
    check('convergence', a.keys.get('EXA_API_KEY') === 'value-a' && a.keys.get('FIRECRAWL_API_KEY') === 'value-b');
    a.keys.set('EXA_API_KEY', 'value-a-rotated');
    const rotated = await a.service.sync(['EXA_API_KEY']);
    check('rotate-one', rotated.state === 'synced' && rotated.sent === 1 && rows.size === 2
      && a.keys.get('FIRECRAWL_API_KEY') === 'value-b');
    const pulledRotation = await b.service.sync();
    check('rotation-converges', pulledRotation.state === 'synced' && b.keys.get('EXA_API_KEY') === 'value-a-rotated'
      && b.keys.get('FIRECRAWL_API_KEY') === 'value-b');
    const before = writes;
    const repeated = await a.service.sync();
    check('repeat', repeated.state === 'synced' && repeated.sent === 0 && writes === before);
    offline = true;
    const broken = await b.service.sync();
    check('line-down', broken.state === 'offline' && broken.reason === 'line-down' && b.keys.get('EXA_API_KEY') === 'value-a-rotated');
    offline = false;
    a.keys.delete('FIRECRAWL_API_KEY');
    const deleted = await a.service.sync(['FIRECRAWL_API_KEY']);
    const deletePulled = await b.service.sync();
    check('delete-propagates', deleted.state === 'synced' && deleted.sent === 1
      && [...rows.values()].filter(row => row.item.deleted).length === 1
      && deletePulled.state === 'synced' && !b.keys.has('FIRECRAWL_API_KEY')
      && b.keys.get('EXA_API_KEY') === 'value-a-rotated');
    const beforeEmpty = writes;
    a.keys.set('site:empty.test:password', '');
    const empty = await a.service.sync(['site:empty.test:password']);
    check('empty-not-published', empty.state === 'synced' && writes === beforeEmpty && rows.size === 2);
    a.keys.delete('site:empty.test:password');
    a.keys.set('EXA_API_KEY', 'value-new');
    writeOffline = true;
    const failedWrite = await a.service.sync(['EXA_API_KEY']);
    writeOffline = false;
    const retried = await a.service.sync(['EXA_API_KEY']);
    const pulledRetry = await b.service.sync();
    check('write-retry', failedWrite.state === 'offline' && failedWrite.reason === 'write-down'
      && retried.state === 'synced' && retried.sent === 1 && pulledRetry.state === 'synced'
      && b.keys.get('EXA_API_KEY') === 'value-new');
    a.keys.set('EXA_API_KEY', 'value-concurrent');
    const beforeConcurrent = writes;
    const concurrent = await Promise.all([a.service.sync(['EXA_API_KEY']), a.service.sync(['EXA_API_KEY'])]);
    const concurrentPulled = await b.service.sync();
    check('concurrent-one-write', concurrent.every(answer => answer.state === 'synced')
      && concurrent.reduce((sum, answer) => sum + answer.sent, 0) === 1 && writes === beforeConcurrent + 1
      && concurrentPulled.state === 'synced' && b.keys.get('EXA_API_KEY') === 'value-concurrent');
    const exaMark = vaultNameMark(card.recoverySecret, card.vault, 'EXA_API_KEY');
    corruptMark = exaMark;
    const damaged = await b.service.sync();
    check('damaged-refused', damaged.state === 'synced' && damaged.refused.some(row => row.name === 'EXA_API_KEY' && row.reason === 'item-refused')
      && b.keys.get('EXA_API_KEY') === 'value-concurrent');
    corruptMark = undefined;
    a.keys.set('EXA_API_KEY', 'value-a-conflict');
    b.keys.set('EXA_API_KEY', 'value-b-conflict');
    const firstConflict = await a.service.sync(['EXA_API_KEY']);
    const secondConflict = await b.service.sync(['EXA_API_KEY']);
    check('conflict-preserved', firstConflict.state === 'synced' && secondConflict.state === 'synced'
      && others.length === 1 && a.keys.get('EXA_API_KEY') === 'value-a-conflict'
      && b.keys.get('EXA_API_KEY') === 'value-b-conflict');
    if (checks.length) return simWorldFailure('partial-check-failed', checks.join(', '));
    return simWorldFailure(MISSING, MISSING);
  },
}];
