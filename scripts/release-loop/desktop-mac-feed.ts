import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { lt, prerelease } from 'semver';
import type { FeedFetch } from '../../apps/desktop/src/feed-pointer.js';
import { canonicalJson } from '../../apps/desktop/src/doctor-remedy.js';
import { desktopDigest, desktopReleaseManifest, desktopReleasePolicy, stageMacUpdate } from './desktop-build-node.js';
import { type BuiltFrom, dryRunFeedPolicy, executeFeedPublish, gcloudUpload, loadFeedPolicy, planFeedPublish, readLivePointer, reportUploadIdentity, resolveUploadIdentity, verifyUntilVisible } from './desktop-feed-publish.js';
import { readWindowsFeedKey } from './desktop-win-feed-stage.js';
import { verifyMacRelease } from './desktop-mac-sign.js';
import { checkPlatformFeed } from './release-feed-check.js';
import { runCommand, type GraphContext } from './node-verdict.js';

// Observation: verified CDN receipt. Basis: the exact copied DMG and extracted ZIP pass Apple's checks.
// Recovery: fail the build visit; repair signing/feed configuration and retry. Public promotion is separate.
export async function publishMacFeed(context: GraphContext, build: Record<string, any>, deps: {
  run?: typeof runCommand; vault?: Parameters<typeof readWindowsFeedKey>[0];
  trusted?: Parameters<typeof readWindowsFeedKey>[1]; fetchFeed?: FeedFetch;
  upload?: Parameters<typeof executeFeedPublish>[1]; policy?: ReturnType<typeof loadFeedPolicy>;
  from?: Omit<BuiltFrom, 'commit'>;
} = {}) {
  const release = desktopReleasePolicy(), manifest = desktopReleaseManifest(context, release);
  const dryRun = (context.input as { dryRun?: unknown }).dryRun === true || process.env.ELANOUS_RELEASE_DRY_RUN === '1';
  const policy = deps.policy ?? (dryRun ? dryRunFeedPolicy(loadFeedPolicy()) : loadFeedPolicy()), mac = policy.mac;
  if (build.outcome !== 'ok' || build.version !== manifest.version || build.commit !== manifest.sourceCommit ||
      !build.macSign?.ok || !build.macUpdate?.zip || prerelease(manifest.version) || lt(manifest.version, mac.first_stable))
    throw Error('Mac feed requires a verified stable release build');
  const scratch = mkdtempSync(join(tmpdir(), 'mac-feed-'));
  try {
    const folder = join(scratch, mac.path), verifyDir = join(scratch, 'verify'), extracted = join(verifyDir, 'zip');
    mkdirSync(folder, { recursive: true }); mkdirSync(extracted, { recursive: true });
    const dmg = build.macSign.dmg.name, zip = build.macUpdate.zip;
    for (const name of [dmg, zip, zip + '.blockmap']) {
      if (typeof name !== 'string' || basename(name) !== name) throw Error('Invalid Mac artifact name');
      copyFileSync(join(build.assetsDir, name), join(folder, name));
    }
    const expectedDmg = build.assets.find((a: { name: string }) => a.name === dmg)?.sha256;
    if (!expectedDmg || await desktopDigest(join(folder, dmg), 'sha256', 'hex') !== expectedDmg ||
        await desktopDigest(join(folder, zip), 'sha512', 'base64') !== build.macUpdate.sha512 ||
        await desktopDigest(join(folder, zip + '.blockmap'), 'sha256', 'hex') !== build.macUpdate.blockmapSha256)
      throw Error('Mac artifact differs from build receipt');
    copyFileSync(join(folder, dmg), join(verifyDir, dmg));
    const run = deps.run ?? runCommand;
    if (run('ditto', ['-x', '-k', join(folder, zip), extracted], undefined, release.command_timeout_ms).status !== 0)
      throw Error('Mac update ZIP extraction failed');
    verifyMacRelease(verifyDir, { identity: '', notaryProfile: '', keychainPath: '', keychainPassword: '' },
      release.mac_sign, run, release.command_timeout_ms);
    // Regenerate metadata from the ZIP that passed verification, not builder-supplied YAML.
    const meta = join(scratch, 'metadata'); mkdirSync(meta);
    await stageMacUpdate(folder, meta, manifest.version);
    copyFileSync(join(meta, 'latest-mac.yml'), join(folder, mac.manifest));
    const fetchFeed = deps.fetchFeed ?? fetch, live = await readLivePointer(policy, fetchFeed);
    const stable = live?.pointer.channels.stable;
    if (stable && lt(manifest.version, stable.darwin?.version ?? stable.version)) throw Error('Mac feed rollback refused');
    const key = readWindowsFeedKey(deps.vault, deps.trusted);
    const unsigned = { v: 1, channels: { ...live?.pointer.channels, stable: { ...stable,
      version: stable && lt(manifest.version, stable.version) ? stable.version : manifest.version,
      darwin: { version: manifest.version, manifest: mac.path + mac.manifest, sha512: build.macUpdate.sha512,
        dmg: { path: mac.path + dmg, sha256: expectedDmg }, verified: true } } }, published_at: new Date().toISOString(), kid: key.kid };
    writeFileSync(join(scratch, 'pointer.json'), JSON.stringify({ ...unsigned, signature: key.sign(Buffer.from(canonicalJson(unsigned))) }));
    const plan = planFeedPublish(scratch, policy, live, {}, 'elanous', { versions: [], generation: '0' }, join(scratch, 'no-notes'));
    // DMG joins the immutable objects before metadata and the generation-guarded pointer commit.
    plan.uploads.unshift(...[policy.releases_prefix + manifest.version + '/' + dmg, policy.feed_prefix + mac.path + dmg]
      .map(object => ({ file: join(folder, dmg), object, immutable: true, cacheControl: policy.cache_control.artifact })));
    const identity = resolveUploadIdentity(policy);
    reportUploadIdentity(identity);
    await executeFeedPublish(plan, deps.upload ?? (object => gcloudUpload(policy, object, run, identity)), { ...deps.from, commit: manifest.sourceCommit });
    await verifyUntilVisible(policy, plan, fetchFeed);
    await checkPlatformFeed('darwin', manifest.version, policy, fetchFeed, deps.trusted);
    return { outcome: 'ok', version: manifest.version, commit: manifest.sourceCommit, macFeedVerified: true };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
