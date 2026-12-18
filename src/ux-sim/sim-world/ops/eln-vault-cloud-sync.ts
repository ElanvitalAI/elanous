import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSecretBackupCommands } from '../../../cli/secret-backup-cli.js';
import { createMemberCloudBackupApi, decryptMemberBackup } from '../../../nexus/members/cloud-backup-e2e.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-VAULT-CLOUD-SYNC',
  title: 'Member vault sync keeps the newest encrypted generation and its history',
  async run(ctx) {
    const file = (name: string) => join(ctx.universeRoot, name);
    const store = createMemberStore({ path: file('members.sqlite') });
    const now = () => new Date('2026-11-14T00:00:00Z');
    const dbPath = file('cloud.sqlite');
    const api = createMemberCloudBackupApi({ dbPath, memberStore: store, now });
    const db = new Database(dbPath, { readonly: true });
    try {
      store.provisionPlan({ plan: 'free', entitlements: { 'backup.sync': true, 'relay.connect': true,
        'backup.maxSyncBytes': 1048576, 'backup.maxGenerations': 4, 'backup.dataKinds': ['secrets'] } });
      for (const name of ['alice', 'bob']) {
        const member = store.register({ sub: name, email: name + '@example.test', emailVerified: true, name },
          { consents: { privacy: 'v1', terms: 'v1' } });
        writeFileSync(file(name), store.createSession(member.id, now().toISOString()).token, { mode: 0o600 });
      }
      let leaked = false;
      let writes = 0;
      const transport = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (request.body) {
          writes++;
          leaked ||= /OPENAI_API_KEY|vault-fixture/.test(await request.clone().text());
        }
        const response = await api.handle(request);
        if (!response) throw new Error('Unexpected backup route');
        return response;
      }) as typeof fetch;
      const restored: string[] = [];
      const run = async (action: string, device: string, value: string, member = 'alice') => {
        const cli = new Command('secret');
        let code = -1;
        let line = '';
        registerSecretBackupCommands(cli, {
          initializeBackend() {}, fetch: transport, setExitCode: result => { code = result; },
          output: { log: message => { line = message; }, error: message => { line = message; } },
          listSecrets: async () => ['OPENAI_API_KEY'], getSecret: async () => value,
          importSecrets: async entries => {
            restored.push(entries.OPENAI_API_KEY!);
            return { imported: true, conflicts: [], changedSinceConfirmation: false };
          },
        });
        await cli.parseAsync(['backup', action, '--url', 'https://vault.example.test',
          '--identity-file', file(device), '--session-file', file(member)], { from: 'user' });
        return { code, line };
      };
      const initial = await run('push', 'primary', 'vault-fixture-old');
      copyFileSync(file('primary'), file('peer'));
      const latest = await run('push', 'primary', 'vault-fixture-new');
      const stale = await run('push', 'peer', 'vault-fixture-old');
      const denied = await run('restore', 'peer', '', 'bob');
      const recovered = await run('restore', 'peer', '');
      const archive = db.query('SELECT generation,envelope FROM member_backup_history').all() as
        Array<{ generation: number; envelope: string }>;
      const stored = ['member_backup', 'member_backup_history', 'member_backup_retry']
        .map(table => JSON.stringify(db.query('SELECT * FROM ' + table).all())).join('');
      const identity = JSON.parse(readFileSync(file('peer'), 'utf8'));
      const old = archive.length === 1 && archive[0]!.generation === 1
        && new TextDecoder().decode(await decryptMemberBackup(JSON.parse(archive[0]!.envelope), {
          publicKey: Buffer.from(identity.recoveryPublicKey, 'base64'), secretKey: Buffer.from(identity.recoverySecretKey, 'base64'),
        }, { id: identity.id, minGeneration: 1, trustedSenderPublicKey: Buffer.from(identity.senderPublicKey, 'base64') }))
          === '{"version":1,"entries":{"OPENAI_API_KEY":"vault-fixture-old"}}';
      const encrypted = !leaked && !/OPENAI_API_KEY|vault-fixture/.test(stored);
      const isolated = denied.code === 1 && denied.line.includes('BACKUP_RECOVERY_DENIED') && restored.length === 1;
      const newest = initial.code === 0 && initial.line.endsWith('generation=1')
        && latest.code === 0 && latest.line.endsWith('generation=2') && writes === 2
        && stale.code === 1 && stale.line.includes('retry=restore-latest-before-pushing')
        && recovered.code === 0 && recovered.line === 'restored\t1\tgeneration=2' && restored[0] === 'vault-fixture-new';
      ctx.recorder.event('vault.sync', { encrypted, isolated, newest, old, writes });
      return encrypted && isolated && newest && old ? { ok: true }
        : simWorldFailure('Vault sync invariant failed', JSON.stringify({ encrypted, isolated, newest, old, writes }));
    } finally { db.close(); api.close(); store.close(); }
  },
}];
