import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorldBridge } from '../../../browser-world/bridge.js';
import { memberPagePublishPort } from '../../../browser-world/member-publish.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import {
  MEMBER_FILE_IAM_EVIDENCE_NAME, MEMBER_FILE_LEDGER_NAME, MEMBER_FILE_OBJECT_CREATOR_ROLE, memberFileIamEvidenceCanonical,
} from '../../../cli/member-file-quick-publish.js';
import type { ObjectStore } from '../../../storage/object-store.js';
import type { SimWorldScenario } from '../types.js';

export const MEMBER_PUBLISH_SCENE = 'MEMBER-PUBLISH';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: MEMBER_PUBLISH_SCENE,
  title: 'ELANOUS-BROWSER-EXT-ACCOUNT-7 publishes page text as a test member',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = () => new Date('2026-12-07T03:00:00Z');
    const handle = 'simshare';
    const bucket = 'sim-member-pages';
    const expectedUrl = 'https://publisher.example.test/synthetic-page';
    const pageText = 'Synthetic public page text.';
    const evidence = {
      principal: 'local', bucket, roles: [MEMBER_FILE_OBJECT_CREATOR_ROLE],
      policyHash: 'synthetic-policy', at: now().toISOString(),
    };
    const keys = generateKeyPairSync('ed25519');
    const der = keys.publicKey.export({ format: 'der', type: 'spki' });
    const pubkey = join(root, 'publisher-key.b64');
    writeFileSync(pubkey, der.toString('base64'), { mode: 0o444 });
    writeFileSync(join(root, MEMBER_FILE_IAM_EVIDENCE_NAME), JSON.stringify({
      ...evidence, seal: sign(null, Buffer.from(memberFileIamEvidenceCanonical(evidence)), keys.privateKey).toString('base64'),
    }), { mode: 0o600 });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ storage: {
      provider: 'local', localDir: join(root, 'objects'), publicBucket: bucket,
      memberFilePublish: { testHandles: [handle], objectCreatorGrants: [{ principal: evidence.principal, bucket }] },
    } }));

    const unexpectedCalls: string[] = [];
    const unexpected = () => {
      unexpectedCalls.push('unexpected operation');
      throw new Error('Unexpected external operation in member-publish');
    };
    const puts: string[] = [];
    const store: ObjectStore = {
      provider: 'local',
      put(key, body, opts) {
        if (!key.startsWith(`members/${handle}/public/`) || Buffer.from(body).toString() !== pageText
            || opts?.public !== true || opts.contentType !== 'text/plain; charset=utf-8') unexpected();
        puts.push(key);
        ctx.recorder.event('member-publish.fake-put', { handle, key });
      },
      publicUrl(key) { return key === puts[0] ? expectedUrl : null; },
      delete: unexpected, get: unexpected, head: unexpected, list: unexpected,
    };
    const bridge = new WorldBridge({
      policy: parseWorldPolicy(), configDir: root, home: root, surface: 'companion', now,
      log: (line) => ctx.recorder.event('member-publish.world', { line }),
      ports: {
        publishMemberPage: memberPagePublishPort(root, {
          env: { NODE_ENV: 'test' }, now, store, resolveUploadCredential: unexpected,
          resEvidencePublicKeyPath: pubkey, resEvidencePubkeySha256: createHash('sha256').update(der).digest('hex'),
        }),
        listTools: async () => [], callTool: unexpected, runCli: unexpected, runLocal: unexpected,
      },
    });
    const page = { url: 'https://page.example.test/report', title: 'Report', page: pageText };
    const request = { verb: 'member-publish', ctx: { ...page, input: handle } };
    const noHandle = await bridge.run({ ...request, ctx: { ...page, selection: handle }, confirmed: true });
    const pending = await bridge.run(request);
    const other = await bridge.run({ ...request, ctx: { ...page, input: 'outsider' }, confirmed: true });
    if (noHandle.status !== 'needs-input' || pending.status !== 'needs-consent' || other.status !== 'failed' || puts.length) {
      throw new Error('Member publishing must require an explicit test handle and per-run consent before uploading');
    }
    ctx.recorder.event('member-publish.gates', { missingHandle: noHandle.status, unconfirmed: pending.status, nonTestHandle: other.status });
    const result = await bridge.run({ ...request, confirmed: true, remember: true });
    const next = await bridge.run(request);
    if (result.status !== 'ok' || result.text !== expectedUrl || result.receipt.result !== expectedUrl
        || puts.length !== 1 || unexpectedCalls.length || next.status !== 'needs-consent') {
      throw new Error(`Expected the fake publisher URL and one upload, got ${result.status}: ${result.text}`);
    }
    const rows = readFileSync(join(root, MEMBER_FILE_LEDGER_NAME), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    if (rows.length !== 1 || rows[0].handle !== handle || rows[0].key !== puts[0]
        || readdirSync(root).some(name => name.startsWith('member-page-') || name === 'objects')) {
      throw new Error('Expected one test member file ledger entry and no leftover staging file');
    }
    ctx.recorder.event('member-publish.done', { url: result.text, uploads: puts.length });
    return { ok: true };
  },
}];
