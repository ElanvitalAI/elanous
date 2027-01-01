import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { nexusRootDir } from '../nexus/paths.js';
import { parseAppManifest } from '../nexus/apps/app-contract.js';
import { createAppPublishTransport } from '../graph-runner/capability-providers/app-publish.js';
import { readTuiMemberSession, tuiMemberSessionPath } from '../tui/member-session-contract.js';
import { inspectStaticFolder } from './add-folder.js';

/** A sealed snapshot goes through the same owner-checked preview and publication as generated apps. */
export async function prepareStaticSite(folder: string) {
  const session = readTuiMemberSession(tuiMemberSessionPath(getElanousConfigDir(), process.env.ELANOUS_MEMBER_SESSION_FILE));
  if (!session) throw new Error('Sign in to Elanous before adding a site.');
  const response = await fetch(new URL('/v1/members/owner', session.nexusUrl), {
    headers: { authorization: `Bearer ${session.sessionToken}` }, redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Could not verify the site owner.');
  const identity: unknown = await response.json();
  const owner = identity && typeof identity === 'object' && 'memberId' in identity ? identity.memberId : undefined;
  if (typeof owner !== 'string' || !owner.trim()) throw new Error('Could not verify the site owner.');
  const slug = basename(resolve(folder)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  if (!slug) throw new Error('The folder name cannot be used as an app name.');
  const runId = randomUUID();
  const yaml = stringify({ apiVersion: 'elanous.app/v0', slug, title: slug,
    frontend: { kind: 'static-export', out: 'out' }, roles: { public: { via: 'public-read' }, owner: { via: 'nexus-session' } } });
  const parsed = parseAppManifest(yaml);
  if (!parsed.ok) throw new Error('Could not create a site manifest.');
  const base = join(nexusRootDir(), 'app-build-artifacts', createHash('sha256').update(owner).digest('hex'));
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const runRoot = mkdtempSync(join(base, `${runId}-`));
  try {
    const appRoot = join(runRoot, slug), out = join(appRoot, 'out');
    mkdirSync(appRoot, { mode: 0o700 });
    inspectStaticFolder(folder);
    cpSync(folder, out, { recursive: true, dereference: false, errorOnExist: true, force: false });
    inspectStaticFolder(out);
    writeFileSync(join(appRoot, 'app.yaml'), yaml, { flag: 'wx', mode: 0o600 });
    writeFileSync(join(runRoot, '.build-record.json'), JSON.stringify({ ownerId: owner, runId, slug, appRoot: realpathSync(appRoot) }), { flag: 'wx', mode: 0o600 });
    const artifact = { manifest: parsed.manifest, staticExportDir: out, ownerId: owner, runId };
    const transport = createAppPublishTransport(() => session);
    const preview = await transport(slug, { action: 'simulate', runId, artifact });
    if (preview.status !== 'simulated' || typeof preview.receipt !== 'string' || typeof preview.previewUrl !== 'string'
      || typeof preview.expiresAt !== 'string' || !Number.isFinite(Date.parse(preview.expiresAt))) throw new Error('Could not open a site preview.');
    const url = new URL(preview.previewUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid site preview address.');
    return { previewUrl: url.href, publish: async () => {
      if (Date.now() >= Date.parse(preview.expiresAt as string)) throw new Error('The preview expired. Add the folder again.');
      const live = await transport(slug, { action: 'publish', runId, artifact, receipt: preview.receipt });
      if (live.status !== 'published' || typeof live.resultUrl !== 'string') throw new Error('Could not publish the site.');
      const address = new URL(live.resultUrl);
      if (!['http:', 'https:'].includes(address.protocol) || address.username || address.password) throw new Error('Invalid live site address.');
      return address.href;
    }, cleanup: () => rmSync(runRoot, { recursive: true, force: true }) };
  } catch (error) { rmSync(runRoot, { recursive: true, force: true }); throw error; }
}
