// PROMISE-KEPT-RELEASE-OUTSIDE-UPDATE-CHECK — evidence for the shipped release graph tail.
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { runOutsideUpdateCheck } from '../../../../scripts/release-loop/release-outside-update-check-node.js';
import { canonicalJson } from '../../../../apps/desktop/src/doctor-remedy.js';
import type { FeedFetch } from '../../../platform/desktop-update-verify.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './release-outside-update-check.js';

const VERSION = '0.4.28';
const RELEASE_CHECK_NODE = ['release', 'outside', 'update', 'check'].join('-');
const PRIVATE = generateKeyPairSync('ed25519');
const PUBLIC = PRIVATE.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const KID = createHash('sha256').update(PRIVATE.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const sha512 = (data: Buffer) => createHash('sha512').update(data).digest('base64');

function publicFeed(root: string, cliVersion: string, appVersion = VERSION): { fetch: FeedFetch; artifact: Buffer } {
  const artifact = Buffer.from(`synthetic signed installer for ${appVersion}`);
  const cli = Buffer.from(`package/package.json\n${JSON.stringify({ name: 'elanous', version: cliVersion })}`);
  const unsigned = { v: 1, channels: { stable: { version: appVersion, win32: { version: appVersion, publisherName: 'SimKit', sha256: createHash('sha256').update(artifact).digest('hex'), signature: 'valid', timestamped: true, app: 'elanous', url: 'https://simkit.invalid/feed/stable/win-x64/Elanous-windows-x64-setup.exe' } } }, published_at: '2026-12-25T09:00:00.000Z', kid: KID };
  const pointer = JSON.stringify({ ...unsigned, signature: cryptoSign(null, Buffer.from(canonicalJson(unsigned)), PRIVATE.privateKey).toString('base64') });
  const yml = stringify({ version: appVersion, files: [{ url: 'Elanous-windows-x64-setup.exe', sha512: sha512(artifact), size: artifact.length }], path: 'Elanous-windows-x64-setup.exe', sha512: sha512(artifact), releaseDate: '2026-12-25T09:00:00.000Z' });
  const objects = new Map<string, Buffer | string>([
    ['pointer.json', pointer], ['stable/win-x64/latest.yml', yml], ['stable/win-x64/Elanous-windows-x64-setup.exe', artifact], [`releases/${appVersion}/elanous.tgz`, cli],
  ]);
  return { artifact, fetch: (async (input) => {
    const key = new URL(String(input)).pathname.replace('/feed/', '');
    const value = objects.get(key);
    if (value === undefined) return new Response('missing', { status: 404 });
    return new Response(typeof value === 'string' ? value : new Uint8Array(value));
  }) as FeedFetch };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-RELEASE-OUTSIDE-UPDATE-CHECK',
  title: 'Public release verification records every shipped version and raises failures',
  async run(ctx) {
    const old = await existing[0]!.run(ctx);
    if (!old.ok) return old;
    const root = join(ctx.universeRoot, 'outside-update');
    rmSync(root, { recursive: true, force: true }); mkdirSync(root, { recursive: true });
    const feed = publicFeed(root, VERSION);
    const policy = { public_feed_base: 'https://simkit.invalid/feed/', feed_prefix: 'feed/', releases_prefix: 'releases/', windows_stable_path: 'stable/win-x64/', windows_manifest: 'latest.yml', promised_platforms: ['win32', 'darwin'], verify: { request_timeout_ms: 1000, timeout_ms: 1000, retry_interval_ms: 1 }, windows_authenticode: { osslsigncode: 'osslsigncode', powershell: 'powershell', verify_script: 'verify.ps1', trust_bundle: { system: '/dev/null', root_pem: '', sha256: '' } }, cache_control: { metadata: 'no-cache', artifact: 'immutable' }, mac: { path: 'stable/mac-arm64/', manifest: 'latest-mac.yml', first_stable: VERSION }, resume_steps: { win32: 'desktop-feed-publish', darwin: 'desktop-build' }, windows_first_stable: VERSION, standing_approvals: [], windows_receipts: { elanous: '', atelier: '' }, atelier_signing: { product_policy: '', verified_event: '' }, atelier_paths: { win32: '' }, bucket: '', keep_versions: 3, rollout_percent: 100 } as never;
    const verifier = { platform: 'win32' as NodeJS.Platform, run: () => ({ status: 0, stdout: JSON.stringify({ signature: 'valid', timestamped: true, sha256: createHash('sha256').update(feed.artifact).digest('hex') }), stderr: '' }) };
    const priorSystemRoot = process.env.SystemRoot; process.env.SystemRoot = priorSystemRoot ?? '/';
    const common = { policy, trustedKeys: [{ kid: KID, spki: PUBLIC }], verifier, ledgerRoot: root, now: () => new Date('2026-12-25T09:05:00.000Z'), readCliVersion: () => VERSION };
    const commonOutputs = { 'desktop-win-sign': { outcome: 'ok' }, 'desktop-win-feed-stage': { outcome: 'ok' }, 'desktop-feed-publish': { outcome: 'ok' }, 'approve-win-signed-upload': { outcome: 'ok' } };
    const goodCode = await runOutsideUpdateCheck({ nodeId: RELEASE_CHECK_NODE, input: { version: VERSION, previousVersion: '0.4.27' }, outputs: commonOutputs }, { ...common, fetchFeed: feed.fetch });
    const mismatchVersion = '0.4.29';
    const mismatchFeed = publicFeed(root, '0.4.27', mismatchVersion);
    const badCode = await runOutsideUpdateCheck({ nodeId: RELEASE_CHECK_NODE, input: { version: mismatchVersion, previousVersion: VERSION }, outputs: commonOutputs }, { ...common, fetchFeed: mismatchFeed.fetch, readCliVersion: () => '0.4.27' });
    const ledgerPath = join(root, 'release', 'outside-update-check.jsonl');
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { version: string; outcome: string; opCard?: string });
    ctx.recorder.event('release.outside-update-check', { goodCode, badCode, ledgerRows: rows.length, failureCard: Boolean(rows[1]?.opCard) });
    if (goodCode !== 0 || badCode !== 1 || rows.length !== 2 || rows[0]?.outcome !== 'OK' || rows[1]?.outcome !== 'FAIL' || !rows[1]?.opCard)
      return { ok: false, diff: `outside check expected OK then FAIL with one ledger row and OP card; got ${JSON.stringify({ goodCode, badCode, rows })}`, reason: 'outside-update-check: mismatch did not fail with ledger row and OP card' };

    {
      // A separate public CLI tarball cannot establish what was bundled in the installer.
      const inspectRoot = join(root, 'installer-input');
      const requested: string[] = [];
      let inspected = '';
      const inspectCode = await runOutsideUpdateCheck({ nodeId: RELEASE_CHECK_NODE, input: { version: VERSION, previousVersion: '0.4.27' }, outputs: commonOutputs }, {
        ...common, ledgerRoot: inspectRoot,
        fetchFeed: (async (input, init) => { requested.push(String(input)); return feed.fetch(input, init); }) as FeedFetch,
        readCliVersion: (path) => { inspected = readFileSync(path).equals(feed.artifact) ? path : ''; return VERSION; },
      });
      if (inspectCode !== 0 || !inspected || requested.some(url => url.endsWith('/elanous.tgz')))
        return { ok: false, reason: 'inspector did not receive downloaded installer', diff: `expected verified installer and no separate CLI download; observed ${JSON.stringify({ inspectCode, inspected, requested })}` };
    }

    {
      // The check can start in time but finish after the deadline while downloading or verifying.
      let clock = new Date('2026-12-25T09:05:00.000Z');
      const slowRoot = join(root, 'slow');
      const slowCode = await runOutsideUpdateCheck({ nodeId: RELEASE_CHECK_NODE, input: { version: VERSION, previousVersion: '0.4.27' }, outputs: commonOutputs }, {
        ...common, ledgerRoot: slowRoot, fetchFeed: feed.fetch, now: () => clock,
        readCliVersion: () => { clock = new Date('2026-12-25T09:10:01.000Z'); return VERSION; },
      });
      const slowRows = readFileSync(join(slowRoot, 'release', 'outside-update-check.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      if (slowCode !== 1 || slowRows.length !== 1 || slowRows[0]?.outcome !== 'FAIL' || !slowRows[0]?.opCard || !slowRows[0]?.error?.includes('within 10 minutes'))
        return { ok: false, reason: 'late completion accepted', diff: `expected FAIL and OP card for completion after ten minutes; observed ${JSON.stringify({ slowCode, slowRows })}` };
    }

    {
      const emptyArtifactCheck = {
        title: 'Reject an empty published artifact',
      };
      const { checkReleaseFeed } = await import('../../../../scripts/release-loop/release-feed-check.js');
      const { loadFeedPolicy } = await import('../../../../scripts/release-loop/desktop-feed-publish.js');
      const { fixtureFeedKey } = await import('../../../../scripts/release-loop/desktop-win-feed-key.fixture.js');
      const policy = { ...loadFeedPolicy(), promised_platforms: ['win32'] };
      const vault = fixtureFeedKey();
      const unsigned = { v: 1, kid: vault.kid, published_at: '2026-12-23T00:00:00.000Z',
        channels: { stable: { version: '0.4.28', win32: { version: '0.4.28' } } } };
      const pointer = { ...unsigned, signature: vault.signer.sign(Buffer.from(canonicalJson(unsigned))) };
      const emptyHash = createHash('sha512').update('').digest('base64');
      const get = async (input: Parameters<typeof fetch>[0]) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith('/pointer.json')) return Response.json(pointer);
        if (path.endsWith('/latest.yml')) return new Response(`version: 0.4.28\npath: setup.exe\nsha512: ${emptyHash}\n`);
        if (path.endsWith('/setup.exe')) return new Response('');
        return new Response(null, { status: 404 });
      };
      try {
        await checkReleaseFeed('0.4.28', policy, get, vault.trusted);
        return { ok: false, reason: 'empty published artifact accepted', diff: 'expected empty artifact to fail' };
      } catch (error) {
        if (!String(error).includes('empty artifact')) return { ok: false, reason: 'wrong failure', diff: `${emptyArtifactCheck.title}: ${String(error)}` };
      }
    }
    return { ok: true };
  },
}];
