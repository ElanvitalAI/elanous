import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSecretBackupCommands } from '../../../cli/secret-backup-cli.js';
import { approvalProofPayload, DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-371902',
  title: 'Organization backup stores ciphertext and preserves local recovery through a GCS outage',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-org-backup-'));
    try {
      const ledger = new DecisionLedger({ stateDir: root });
      const identity = join(root, 'identity.json');
      const value = `SYNTHETIC-ORG-KEY-${ctx.seed}`;
      const bucket = 'synthetic-org-backups';
      const name = 'OPENAI_API_KEY';
      const destination = `gs://${bucket}?names=${name}`;
      let outage = false;
      let uploads = 0;
      let data: string | undefined;
      let key: string | null = null;
      let cloudGeneration = '0';
      let restored: Record<string, string> | undefined;
      const fail = (reason: string) => ({ ok: false as const, reason, diff: reason });
      const run = async (args: string[]) => {
        const program = new Command();
        let exit = -1;
        const output: string[] = [];
        registerSecretBackupCommands(program.command('secret'), {
          stateDir: root, initializeBackend: () => {},
          output: { log: line => output.push(line), error: line => output.push(line) },
          setExitCode: code => { exit = code; },
          organizationHeaders: async () => new Headers({ authorization: 'Bearer synthetic' }),
          getSecret: async id => id === name ? value : undefined,
          importSecrets: async entries => {
            restored = entries;
            return { imported: true, conflicts: [], changedSinceConfirmation: false };
          },
          fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            const headers = new Headers(init?.headers);
            if (url.hostname !== 'storage.googleapis.com' || headers.get('authorization') !== 'Bearer synthetic'
              || headers.has('cookie') || headers.get('x-goog-user-project') !== 'elanous-ops')
              throw new Error('Wrong GCS transport');
            if (outage) return new Response(null, { status: 503 });
            if (init?.method === 'POST') {
              if (url.pathname !== '/upload/storage/v1/b/synthetic-org-backups/o'
                || url.searchParams.get('uploadType') !== 'media'
                || url.searchParams.get('ifGenerationMatch') !== cloudGeneration) return new Response(null, { status: 412 });
              key = url.searchParams.get('name');
              data = String(init.body);
              cloudGeneration = String(++uploads + 8100);
              return Response.json({ generation: cloudGeneration });
            }
            if (!data || url.pathname !== `/storage/v1/b/synthetic-org-backups/o/${encodeURIComponent(key ?? '')}`)
              return new Response(null, { status: 404 });
            if (url.searchParams.get('fields') === 'generation') return Response.json({ generation: cloudGeneration });
            if (url.searchParams.get('alt') === 'media' && url.searchParams.get('generation') === cloudGeneration)
              return new Response(data);
            return new Response(null, { status: 400 });
          }) as typeof fetch,
        });
        await program.parseAsync(['secret', 'backup', ...args], { from: 'user' });
        return { exit, text: output.join('\n') };
      };
      const backup = (action: string, extra: string[] = []) =>
        run([action, '--url', destination, '--identity-file', identity, ...extra]);
      const invalid = await run(['request-org-scope', '--bucket', 'g00gle-backup', '--names', name]);
      if (invalid.exit !== 1 || !invalid.text.includes('BACKUP_CLOUD_SCOPE_INVALID')
        || ledger.list({ status: 'all' }).length !== 0) return fail('Reserved bucket received an approval card');
      const request = await run(['request-org-scope', '--bucket', bucket, '--names', name]);
      const pending = await backup('push');
      if (request.exit !== 0 || pending.exit !== 1 || !pending.text.includes('BACKUP_CLOUD_SCOPE_UNAPPROVED'))
        return fail('Pending scope was not denied');
      const card = ledger.list({ status: 'open' })[0]!;
      const ref = card.refs?.[0];
      if (!ref || !card.raisedAt) return fail('Approval reference missing');
      const keys = generateKeyPairSync('ed25519');
      mkdirSync(join(root, 'release'));
      writeFileSync(join(root, 'release', 'trust-root.json'), JSON.stringify({
        keys: [{ keyId: 'fixture', publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }) }],
      }));
      const approver = { kind: 'human', via: 'telegram', platformUserId: '1234' } as const;
      const payload = approvalProofPayload({ ref, cardId: card.id, raisedAt: card.raisedAt, choice: 'a',
        via: approver.via, platformUserId: approver.platformUserId });
      ledger.decide(card.id, 'a', approver, undefined, undefined, {
        keyId: 'fixture', sig: sign(null, Buffer.from(payload), keys.privateKey).toString('hex'),
      });

      const first = await backup('push');
      if (first.exit !== 0 || !first.text.includes('generation=1') || uploads !== 1 || !data
        || data.includes(value) || !key || !/^org\/elanous\/secret-backups\/[0-9a-f]{64}\/[0-9a-f-]{36}\.json$/.test(key))
        return fail(`GCS ciphertext upload failed: ${first.text}`);
      const noIdentity = await run(['status', '--url', destination, '--identity-file', join(root, 'missing-identity')]);
      if (noIdentity.exit !== 0 || noIdentity.text !== 'backup\tunknown\tremote=none\tlocal=none')
        return fail(`Missing identity must not claim remote absence: ${noIdentity.text}`);
      const present = await backup('status');
      if (present.exit !== 0 || present.text !== 'backup\tpresent\tremote=1\tlocal=1')
        return fail(`Existing identity and backup must remain present: ${present.text}`);
      const savedData = data;
      data = undefined;
      const absent = await backup('status');
      data = savedData;
      if (absent.exit !== 1 || !absent.text.includes('BACKUP_RECOVERY_DENIED'))
        return fail(`Missing previously backed-up object must remain recovery-denied: ${absent.text}`);
      const second = await backup('push');
      if (second.exit !== 0 || !second.text.includes('generation=2') || Number(uploads) !== 2)
        return fail('GCS generation-fenced replacement failed');
      const pinned = readFileSync(identity, 'utf8');
      outage = true;
      const unavailablePush = await backup('push');
      const unavailableRestore = await backup('restore');
      if ([unavailablePush, unavailableRestore].some(result => result.exit !== 1
        || !result.text.includes('BACKUP_REMOTE_UNAVAILABLE') || result.text.includes(value))
        || restored || readFileSync(identity, 'utf8') !== pinned || Number(uploads) !== 2)
        return fail('Cloud outage changed the recovery anchor, imported secrets, or reported success');
      outage = false;
      const digestFile = join(root, 'digest');
      writeFileSync(digestFile, createHash('sha256').update(
        JSON.stringify({ version: 1, entries: { OPENAI_API_KEY: value } }),
      ).digest('hex'), { mode: 0o600 });
      const drill = await backup('drill', ['--digest-file', digestFile, '--ledger-file', join(root, 'drill.jsonl')]);
      const recovered = await backup('restore');
      if (drill.exit !== 0 || drill.text !== 'drill\tok\tgeneration=2'
        || recovered.exit !== 0 || JSON.stringify(restored) !== JSON.stringify({ OPENAI_API_KEY: value }))
        return fail('Cloud recovery did not restore the approved secret');
      ctx.recorder.event('secret.backup.organization', { uploads, outagePreservedAnchor: true, drill: 'ok' });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
