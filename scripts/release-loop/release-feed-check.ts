import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import type { FeedFetch, FeedTrustedKeys } from '../../apps/desktop/src/feed-pointer.js';
import type { FeedPolicy } from './desktop-feed-publish.js';

// Missing promised rows are RED, even when another platform at the same version is healthy.
// The release CLI loads this module eagerly; the feed and signing code load only when a check runs.
export async function checkReleaseFeed(version?: string, given?: FeedPolicy, get: FeedFetch = fetch,
  keys?: FeedTrustedKeys) {
  const { verifiedFeedPointer, resolveMacFeed } = await import('../../apps/desktop/src/feed-pointer.js');
  const policy = given ?? (await import('./desktop-feed-publish.js')).loadFeedPolicy();
  const read = async (path: string, artifact = false) => {
    const r = await get(new URL(path, policy.public_feed_base), { redirect: 'error',
      signal: AbortSignal.timeout(Math.max(1, artifact ? policy.verify.timeout_ms : Math.min(policy.verify.timeout_ms, policy.verify.request_timeout_ms))) });
    if (!r.ok) throw Error(`Feed check RED: ${path} HTTP ${r.status}`);
    return r;
  };
  const digest = async (path: string, algorithm: string, encoding: 'hex' | 'base64') => {
    const reader = (await read(path, true)).body?.getReader(), hash = createHash(algorithm);
    if (!reader) throw Error('Feed check RED: empty artifact');
    let bytes = 0;
    for (;;) { const { value, done } = await reader.read(); if (done) break; bytes += value.byteLength; hash.update(value); }
    if (!bytes) throw Error('Feed check RED: empty artifact');
    return hash.digest(encoding);
  };
  const pointer = verifiedFeedPointer(await (await read('pointer.json')).json(), keys);
  const checkPlatform = async (platform: string) => {
    const row = pointer.channels?.stable?.[platform];
    if (!row?.version || (version && row.version !== version)) throw Error(`Feed check RED: missing ${platform} ${version ?? ''}`);
    if (platform === 'darwin') resolveMacFeed(pointer, policy.public_feed_base);
    const path = platform === 'darwin' ? row.manifest : policy.windows_stable_path + policy.windows_manifest;
    const m = parse(await (await read(path)).text());
    if (m?.version !== row.version || typeof m.path !== 'string' || !/^[\w.+ -]+\.(zip|exe)$/.test(m.path) ||
        !/^[A-Za-z0-9+/]{86}==$/.test(m.sha512) || (platform === 'darwin' && m.sha512 !== row.sha512))
      throw Error(`Feed check RED: ${platform} manifest mismatch`);
    if (await digest(path.replace(/[^/]+$/, encodeURIComponent(m.path)), 'sha512', 'base64') !== m.sha512)
      throw Error(`Feed check RED: ${platform} artifact mismatch`);
    if (platform === 'darwin') {
      if (!row.dmg?.path?.startsWith(policy.mac.path) || row.dmg.path.includes('..')) throw Error('Feed check RED: missing DMG');
      if (await digest(row.dmg.path, 'sha256', 'hex') !== row.dmg.sha256) throw Error('Feed check RED: DMG mismatch');
    }
  };
  // Every platform is judged, so one missing platform never hides or reddens another. Each RED names its own resume command.
  const red: string[] = [];
  for (const platform of policy.promised_platforms) {
    try { await checkPlatform(platform); } catch (error) {
      const step = policy.resume_steps[platform];
      const run = version ?? pointer.channels?.stable?.[platform]?.version ?? '<version>';
      red.push(`${error instanceof Error ? error.message : String(error)}${step ? ` · resume: eln release graph run ${run} --resume ${step}` : ''}`);
    }
  }
  if (red.length) throw Error(red.join('\n'));
  return { ok: true, platforms: policy.promised_platforms };
}

/** One platform's own publish step answers for that platform only. */
export async function checkPlatformFeed(platform: string, version: string, given?: FeedPolicy, get?: FeedFetch,
  keys?: FeedTrustedKeys) {
  const policy = given ?? (await import('./desktop-feed-publish.js')).loadFeedPolicy();
  return checkReleaseFeed(version, { ...policy, promised_platforms: [platform] }, get, keys);
}
