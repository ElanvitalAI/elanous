import { createPrivateKey, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { lt } from 'semver';
import { desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { executeFeedPublish, gcloudIdentityArgs, gcloudUpload, loadFeedPolicy, planFeedPublish, readLiveNotesIndex, readLivePointer, reportUploadIdentity, resolveUploadIdentity, verifyUntilVisible } from './desktop-feed-publish.js';
import { errorResult, finishNode, nodeOutput, readGraphContext, runCommand, type GraphContext } from './node-verdict.js';

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const record = value as Record<string, unknown>;
  return '{' + Object.keys(record).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}';
}

export async function runDesktopFeedRelease(context: GraphContext, {
  env = process.env, fetchFeed = fetch, run = runCommand, now = () => new Date(),
} = {}) {
  if (context.nodeId !== 'desktop-feed-release') throw new Error('Wrong desktop-feed-release graph visit');
  const releasePolicy = desktopReleasePolicy();
  const manifest = desktopReleaseManifest(context, releasePolicy);
  const build = context.outputs['desktop-build'];
  const upload = context.outputs['desktop-assets-upload'];
  if (build?.outcome === 'error' && upload?.outcome === 'ok' && upload.version === manifest.version && upload.commit === manifest.sourceCommit && upload.macSkipped === true)
    return { outcome: 'ok' as const, verdict: 'pass' as const, version: manifest.version, summary: `Mac feed unchanged: ${String(upload.macReason)}` };
  for (const receipt of [build, upload]) {
    if (receipt?.outcome !== 'ok' || receipt.version !== manifest.version || receipt.commit !== manifest.sourceCommit)
      throw new Error('Desktop feed requires build and public asset receipts for the release cut');
  }
  const stagedDir = nodeOutput(context, 'desktop-build', 'stagedDir');
  if (!isAbsolute(stagedDir)) throw new Error('Expected an absolute staged feed directory');
  const kid = env[releasePolicy.feed_signing_kid_env]?.trim();
  const secret = env[releasePolicy.feed_signing_key_env];
  if (!kid || !secret) throw new Error('Desktop feed signing credentials are required for HTTPS publication');
  const key = createPrivateKey(secret);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Desktop feed requires an Ed25519 signing key');

  const policy = loadFeedPolicy();
  const live = await readLivePointer(policy, fetchFeed);
  const channel = releasePolicy.feed_channel;
  const current = live?.pointer.channels[channel];
  if (current && lt(manifest.version, current.version)) {
    throw new Error('Desktop release would roll back the live feed. Use the desktop feed approval graph for rollback.');
  }
  const unsigned = {
    v: 1, channels: { ...live?.pointer.channels, [channel]: { version: manifest.version } },
    published_at: now().toISOString(), kid,
  };
  const pointer = { ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), key).toString('base64') };
  writeFileSync(join(stagedDir, 'pointer.json'), JSON.stringify(pointer));
  const repoNotes = join(stagedDir, 'desktop-notes');
  const index = await readLiveNotesIndex(stagedDir, policy, fetchFeed, repoNotes);
  const plan = planFeedPublish(stagedDir, policy, live, {}, 'elanous', index, repoNotes);
  if (Array.isArray(build.notesErrors)) (plan.notesErrors ??= []).push(...build.notesErrors);
  if (plan.rollback || plan.stable) throw new Error('Feed changes require the desktop feed approval graph');

  const identity = resolveUploadIdentity(policy, env);
  reportUploadIdentity(identity);
  await executeFeedPublish(plan, object => gcloudUpload(policy, object, run, identity), { commit: manifest.sourceCommit });
  await verifyUntilVisible(policy, plan, fetchFeed);
  return { outcome: 'ok' as const, verdict: 'pass' as const, channel, version: manifest.version,
    ...(plan.notesErrors ? { notesErrors: plan.notesErrors } : {}),
    uploadArgs: gcloudIdentityArgs(identity), identityWarnings: identity.warnings,
    summary: 'Desktop dev pointer and macOS feed verified through the CDN' };
}

if (import.meta.main) {
  try {
    const context = readGraphContext();
    process.exitCode = finishNode('desktop-feed-release', context.input.version, await runDesktopFeedRelease(context));
  } catch (error) {
    process.exitCode = finishNode('desktop-feed-release', '', errorResult(error));
  }
}
