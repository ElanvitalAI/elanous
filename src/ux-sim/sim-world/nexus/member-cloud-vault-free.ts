import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMemberCloudBackupRoute } from '../../../nexus/members/member-cloud-backup-route.js';
import { createMemberDeviceStore } from '../../../nexus/members/member-devices.js';
import { encryptApprovedDeviceBackup } from '../../../nexus/members/cloud-secret-vault.js';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair, decryptMemberBackup, encryptMemberBackup } from '../../../nexus/members/cloud-backup-e2e.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'MEMBER-CLOUD-VAULT-FREE';
const missingJourney = 'consent and recovery screens are unmeasured';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'Member vault device loss and encrypted backup recipients',
  async run(ctx) {
    const db = new Database(':memory:');
    try {
      const devices = createMemberDeviceStore(db);
      const input = { pubkeyFpr: 'device-a', name: 'Device A', platform: 'desktop', appVersion: 'sim' };
      const limit = { devicesMax: Number.MAX_SAFE_INTEGER };
      const first = devices.bind('member-a', input, limit);
      assert.equal(first.outcome, 'bound');
      if (first.outcome !== 'bound') throw new Error('device binding failed');
      assert.equal(first.device.status, 'approved');
      devices.revoke(first.device.deviceId);
      const replacement = devices.bind('member-a', { ...input, pubkeyFpr: 'device-b' }, limit);
      assert.equal(replacement.outcome, 'bound');
      if (replacement.outcome !== 'bound') throw new Error('replacement binding failed');
      assert.equal(replacement.device.status, 'pending');
      ctx.recorder.event('member-vault.device-loss', { initial: first.device.status, replacement: replacement.device.status });

      const store = createMemberStore({ path: join(ctx.universeRoot, 'members.sqlite') });
      const route = createMemberCloudBackupRoute({ memberStore: store, dbPath: join(ctx.universeRoot, 'backups.sqlite') });
      const member = store.register({ sub: 'synthetic', email: 'synthetic@example.test', emailVerified: true, name: 'Synthetic' },
        { consents: { privacy: 'v1', terms: 'v1' } });
      const plan = store.memberPlanForMember(member.id);
      assert.ok(plan);
      const kinds = plan.entitlements['backup.dataKinds'];
      assert.ok(Array.isArray(kinds));
      store.provisionPlan({ plan: plan.plan, entitlements: { ...plan.entitlements, 'backup.dataKinds': [...kinds, 'secrets'] } });
      const other = store.register({ sub: 'other', email: 'other@example.test', emailVerified: true, name: 'Other' },
        { consents: { privacy: 'v1', terms: 'v1' } });

      const recovery = await createBackupRecoveryKeyPair();
      const sender = await createBackupSenderKeyPair();
      const keyA = await createBackupRecoveryKeyPair();
      const keyB = await createBackupRecoveryKeyPair();
      const keyC = await createBackupRecoveryKeyPair();
      const otherKey = await createBackupRecoveryKeyPair();
      const fingerprint = (key: Uint8Array) => createHash('sha256').update(key).digest('hex');
      const keyByFingerprint = new Map([[fingerprint(keyA.publicKey), keyA],
        [fingerprint(keyB.publicKey), keyB], [fingerprint(keyC.publicKey), keyC]]);
      const foreign = devices.bind(other.id, { ...input, pubkeyFpr: fingerprint(otherKey.publicKey) }, limit);
      assert.equal(foreign.outcome, 'bound');
      const deviceIds: string[] = [];
      for (const fingerprint of keyByFingerprint.keys()) {
        const bound = devices.bind(member.id, { ...input, pubkeyFpr: fingerprint }, limit);
        assert.equal(bound.outcome, 'bound');
        if (bound.outcome !== 'bound') throw new Error('device binding failed');
        deviceIds.push(bound.device.deviceId);
        if (bound.device.status === 'pending') assert.equal(devices.approve(bound.device.deviceId, 'device')?.status, 'approved');
      }
      const publicKeyForDevice = (deviceId: string) => {
        const device = devices.list(member.id).find(row => row.deviceId === deviceId);
        return device && keyByFingerprint.get(device.pubkeyFpr)?.publicKey;
      };
      const envelope = await encryptApprovedDeviceBackup({ memberId: member.id, devices, publicKeyForDevice,
        plaintext: new TextEncoder().encode('synthetic'), recoveryPublicKey: recovery.publicKey, sender });
      const otherToken = store.createSession(other.id).token;
      const token = store.createSession(member.id).token;
      const sessionFile = join(ctx.universeRoot, 'session');
      const identityFile = join(ctx.universeRoot, 'identity');
      writeFileSync(join(ctx.universeRoot, 'config.json'), '{}\n', { mode: 0o600 });
      writeFileSync(sessionFile, token, { mode: 0o600 });
      const server = Bun.serve({ hostname: 'localhost', port: 0,
        async fetch(request) { return await route.handle(request) ?? new Response(null, { status: 404 }); } });
      try {
        const status = () => simCli(['--config-dir', ctx.universeRoot, 'secret', 'backup', 'status',
          '--url', `http://localhost:${server.port}`, '--session-file', sessionFile, '--identity-file', identityFile],
        { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot,
          allowPaths: [['secret', 'backup', 'status']] });
        const before = await status();
        assert.equal(before.exitCode, 0, before.stderr);
        assert.match(before.stdout, /backup\s+absent/);
        const base = 'http://localhost/v1/members/secret-backups';
        const call = (method: string, path: string, auth: string, body?: unknown, headers: Record<string, string> = {}) =>
          route.handle(new Request(`${base}${path}`, { method,
            headers: { cookie: `__Host-elanous_member_session=${auth}`, ...headers },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
        const created = await call('POST', '', token, envelope, { 'if-match': '"0"', 'idempotency-key': 'scene-create' });
        assert.equal(created?.status, 201);
        const listing = await call('GET', '', token);
        assert.equal(listing?.status, 200);
        const quota = (await listing!.json() as { quota: { maxSyncBytes: number; maxGenerations: number; usedSyncBytes: number; liveGenerations: number } }).quota;
        assert.equal(quota.maxSyncBytes, plan.entitlements['backup.maxSyncBytes']);
        assert.equal(quota.maxGenerations, plan.entitlements['backup.maxGenerations']);
        assert.equal(quota.usedSyncBytes, Buffer.byteLength(JSON.stringify(envelope)));
        assert.equal(quota.liveGenerations, 1);
        ctx.recorder.event('member-vault.quota', { withinBytes: quota.usedSyncBytes <= quota.maxSyncBytes,
          withinGenerations: quota.liveGenerations <= quota.maxGenerations });
        const denied = await call('GET', `/${envelope.id}`, otherToken);
        assert.equal(denied?.status, 404);
        assert.equal((await call('DELETE', `/${envelope.id}`, otherToken, undefined, { 'if-match': '"1"' }))?.status, 404);
        const stored = new Database(join(ctx.universeRoot, 'backups.sqlite'), { readonly: true });
        try {
          const row = stored.query('SELECT envelope FROM member_backup WHERE owner=? AND id=?')
            .get(member.id, envelope.id) as { envelope: string };
          assert.ok(!row.envelope.includes('synthetic'));
          assert.ok(!row.envelope.includes(Buffer.from(recovery.secretKey).toString('base64')));
        } finally { stored.close(); }
        const exported = await call('GET', `/${envelope.id}`, token);
        assert.equal(exported?.status, 200);
        const exportedBody = await exported!.json() as { backup: unknown };
        const plaintext = await decryptMemberBackup(exportedBody.backup, recovery,
          { id: envelope.id, minGeneration: envelope.generation, trustedSenderPublicKey: sender.publicKey });
        assert.equal(new TextDecoder().decode(plaintext), 'synthetic');
        plaintext.fill(0);
        const expected = { id: envelope.id, minGeneration: 1, trustedSenderPublicKey: sender.publicKey };
        await assert.rejects(decryptMemberBackup(exportedBody.backup, otherKey, expected), /BACKUP_RECOVERY_DENIED/);
        for (const key of [keyA, keyB]) {
          const opened = await decryptMemberBackup(exportedBody.backup, key, expected);
          assert.equal(new TextDecoder().decode(opened), 'synthetic');
          opened.fill(0);
        }
        assert.equal(devices.revoke(deviceIds[0]!)?.status, 'revoked');
        const rotated = await encryptApprovedDeviceBackup({ memberId: member.id, devices, publicKeyForDevice,
          plaintext: new TextEncoder().encode('rotated'), recoveryPublicKey: recovery.publicKey, sender,
          id: envelope.id, generation: 2 });
        assert.equal((await call('PUT', `/${envelope.id}`, token, rotated,
          { 'if-match': '"1"', 'idempotency-key': 'scene-rotate' }))?.status, 200);
        const fetched = await call('GET', `/${envelope.id}`, token);
        assert.equal(fetched?.status, 200);
        const newBackup = (await fetched!.json() as { backup: unknown }).backup;
        await assert.rejects(decryptMemberBackup(newBackup, keyA, expected), /BACKUP_RECOVERY_DENIED/);
        for (const key of [keyB, keyC, recovery]) {
          const opened = await decryptMemberBackup(newBackup, key, expected);
          assert.equal(new TextDecoder().decode(opened), 'rotated');
          opened.fill(0);
        }
        ctx.recorder.event('member-vault.recipients', { approved: true, revokedDenied: true, recovery: true, foreignDenied: true });
        const deleted = await call('DELETE', `/${envelope.id}`, token, undefined, { 'if-match': '"2"' });
        assert.equal(deleted?.status, 200);
        const measured = new Database(join(ctx.universeRoot, 'backups.sqlite'), { readonly: true });
        try {
          assert.deepEqual(measured.query('SELECT envelope,deleted FROM member_backup WHERE owner=? AND id=?')
            .get(member.id, envelope.id), { envelope: '', deleted: 1 });
        } finally { measured.close(); }
        ctx.recorder.event('member-vault.export-delete', { created: 201, crossTenant: 404, recovered: true, deleted: true });
        const inFlightEnvelope = await encryptMemberBackup(new TextEncoder().encode('in-flight'), recovery.publicKey, sender);
        let bodyController!: ReadableStreamDefaultController<Uint8Array>;
        let beginRead!: () => void;
        const reading = new Promise<void>(resolve => { beginRead = resolve; });
        const body = new ReadableStream<Uint8Array>({
          start(controller) { bodyController = controller; },
          pull() { beginRead(); },
        });
        const upload = route.handle(new Request('http://localhost/v1/members/secret-backups', {
          method: 'POST', headers: { cookie: `__Host-elanous_member_session=${token}`,
            'if-match': '"0"', 'idempotency-key': 'scene-upload' }, body,
        }));
        assert.ok(upload);
        await reading;
        assert.equal(store.revokeSession?.(token), true);
        bodyController.enqueue(new TextEncoder().encode(JSON.stringify(inFlightEnvelope)));
        bodyController.close();
        assert.equal((await upload)?.status, 401);
        const saved = new Database(join(ctx.universeRoot, 'backups.sqlite'), { readonly: true });
        try { assert.deepEqual(saved.query('SELECT COUNT(*) AS n FROM member_backup WHERE id=?').get(inFlightEnvelope.id), { n: 0 }); }
        finally { saved.close(); }
        ctx.recorder.event('member-vault.in-flight', { status: 401, stored: false });
        const after = await status();
        assert.equal(after.exitCode, 1);
        assert.match(after.stderr, /401/);
        ctx.recorder.event('member-vault.cli-session', { before: 'absent', after: 'unauthorized' });
      } finally { server.stop(true); route.close(); store.close(); }

      return { ok: false, diff: missingJourney, reason: missingJourney };
    } finally { db.close(); }
  },
}];
