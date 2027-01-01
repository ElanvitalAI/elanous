import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { canonicalJson, kidOf, pruneStore, repairPolicy, storeKeepSet, type RepairPart } from '../../../../apps/desktop/src/doctor-remedy.js';
import { verifyManifest, type RepairManifest } from '../../../../apps/desktop/src/doctor-remedy.js';
import { mergeManifest, saveManifestHistory, signManifest } from '../../../../scripts/release-loop/doctor-remedy-publish.js';
import { collectRecentPartReferences, createScopeCoordination, planReleaseRetention, planPartRetention, retentionConfig, runRetention, type CoordinationLease, type StoredObject, type ObservationState } from '../../../../scripts/release-loop/release-retention.js';
import { cleanupWindowsOldUpdateFiles } from '../../../instance/cli-bin.js';

// Real publisher and collector, with a synthetic bucket and signing identity.
async function signedRetention(): Promise<string | null> {
  const pair = generateKeyPairSync('ed25519');
  const spki = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const kid = kidOf(spki);
  const pem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keys = [{ kid, spki }];
  const history = new Map<string, string>();
  const digests: string[] = [];
  let live: RepairManifest | null = null;
  // source: graphs/policies/desktop-update-feed.yaml — five retained generations plus an orphan.
  for (let n = 1; n <= 6; n++) {
    const bytes = Buffer.from(`synthetic part ${n}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    digests.push(sha256);
    const part: RepairPart = { id: `part-${n}`, kind: 'cli-deps-cache', symptom: 'FIRSTRUN_DEPS_MISSING', name: 'cache.tgz', size: bytes.length, sha256, match: { package_sha256: sha256 } };
    live = signManifest(mergeManifest(live, part, kid, '2026-12-19T00:00:00Z', 1), pem);
    await saveManifestHistory(live, { read: async name => history.get(name) ?? null, create: async (name, body) => { history.set(name, body); } });
  }
  const cfg = retentionConfig();
  if (cfg.keepReleases !== 5 || cfg.orphanGraceMs !== 604800000) return 'expected five generations and seven days grace';
  const readRefs = () => collectRecentPartReferences(verifyManifest(live!, keys), cfg.keepReleases, async name => history.get(name) ?? null, text => verifyManifest(text, keys));
  const refs = await readRefs();
  if (digests.map(d => refs.has(d)).join(',') !== 'false,true,true,true,true,true') return 'recent signed generations did not protect exactly five parts';
  let rejected = false;
  try { await collectRecentPartReferences(live!, cfg.keepReleases, async () => '{"broken":true}', text => verifyManifest(text, keys)); } catch { rejected = true; }
  if (!rejected) return 'broken signed history was accepted';
  const prefix = 'feed/doctor-remedy/';
  const names = digests.map(d => `${prefix}${d}-cache.tgz`);
  const bucket = new Set(names);
  let state: ObservationState | null = null;
  let generation = 0;
  let lease: CoordinationLease | null = null;
  let leaseGeneration = '0';
  const coordination = createScopeCoordination({
    read: async () => ({ lease, generation: leaseGeneration }),
    write: async (_scope, next, expected) => { if (expected !== leaseGeneration) throw Error('conflict'); lease = next; leaseGeneration = '1'; return '1'; },
    remove: async (_scope, expected) => { if (expected !== leaseGeneration) throw Error('conflict'); lease = null; leaseGeneration = '0'; },
  }, { isReferenced: async name => (await readRefs()).has(name.slice(prefix.length, prefix.length + 64)) });
  let receipt = '';
  const io = {
    observations: { read: async () => ({ state, generation: String(generation) }), write: async (_scope: string, next: ObservationState, expected: string) => { if (expected !== String(generation)) throw Error('conflict'); state = next; generation++; } },
    coordination,
    remove: async (name: string) => { bucket.delete(name); },
    writeReceipt: async (_name: string, body: string) => { receipt = body; },
  };
  const start = new Date('2026-12-19T00:00:00Z');
  const plan = () => planPartRetention([...bucket].map(name => ({ name, updated: start.toISOString() })), refs, cfg, start.getTime(), prefix, 'manifest.json');
  const first = await runRetention(plan(), io, true, start, cfg.receiptsPrefix, cfg.orphanGraceMs);
  if (first.refused || first.deleted.length !== 0 || first.grace.join(',') !== names[0]) return 'orphan was not held during grace';
  const end = new Date(start.getTime() + cfg.orphanGraceMs);
  const second = await runRetention(plan(), io, true, end, cfg.receiptsPrefix, cfg.orphanGraceMs);
  const saved = JSON.parse(receipt) as { deleted: string[]; failed: string[]; dry: boolean };
  if (second.refused || second.deleted.join(',') !== names[0] || saved.deleted.join(',') !== names[0] || saved.failed.length !== 0 || saved.dry || bucket.size !== 5) return 'expired orphan was not deleted and receipted while five parts survived';
  const again = await runRetention(plan(), io, true, end, cfg.receiptsPrefix, cfg.orphanGraceMs);
  if (again.refused || again.deleted.length !== 0 || bucket.size !== 5) return 'repeated GC changed surviving parts';
  return null;
}

/** Exercise Windows startup cleanup on installer-owned backups, keeping unrelated user files. */
function updateBackups(store: string): string | null {
  mkdirSync(store, { recursive: true });
  const active = join(store, 'bun.exe');
  const user = join(store, 'notes.old-123');
  writeFileSync(active, 'active');
  writeFileSync(user, 'user data');
  // source: graphs/policies/desktop-update-feed.yaml — exercise five release cycles.
  for (let release = 1; release <= 5; release++) {
    const backup = join(store, `bun.exe.old-${release}`);
    writeFileSync(backup, 'installer backup');
    const result = cleanupWindowsOldUpdateFiles({ NODE_ENV: 'test' }, { platform: 'win32', cleanupDirs: [store] });
    if (result.removed.length !== 1 || result.removed[0] !== backup || result.skipped.length || existsSync(backup)) return `update backup cleanup failed on release ${release}`;
    if (readFileSync(active, 'utf8') !== 'active' || readFileSync(user, 'utf8') !== 'user data') return 'update cleanup changed active or user files';
    if (cleanupWindowsOldUpdateFiles({ NODE_ENV: 'test' }, { platform: 'win32', cleanupDirs: [store] }).removed.length) return 'repeated update cleanup removed another file';
  }
  return null;
}

/** The person's own PC over five releases: the parts of the release in use and of the one before stay, older ones go, the person's files stay. */
function pcKeepsTwo(store: string): string | null {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const policy = { ...repairPolicy(), trustedKeys: [{ kid: kidOf(spki), spki }] };
  const sha = (name: string) => createHash('sha256').update(name).digest('hex');
  const parts = (release: number) => ['cli-deps-cache', 'bun-runtime'].map((kind): RepairPart =>
    ({ id: `${kind}-${release}`, kind, symptom: 'S', name: 'part.bin', sha256: sha(`${kind}-${release}`), size: 1, min_app_version: '0.4.19' }));
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, 'my-notes.txt'), 'mine');
  mkdirSync(join(store, 'my-folder'));
  for (let release = 1; release <= 5; release++) {
    const unsigned = { v: 1 as const, kid: kidOf(spki), sequence: release, published_at: 't', parts: parts(release), remedies: [], hotfix: [] };
    if (release > 1) writeFileSync(join(store, `manifest-${release - 1}.json`), readFileSync(join(store, 'manifest.json')));
    writeFileSync(join(store, 'manifest.json'), JSON.stringify({ ...unsigned, signature: sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') }));
    for (const part of parts(release)) mkdirSync(join(store, part.sha256));
    pruneStore(store, storeKeepSet(store, parts(release)[0]!.sha256, policy.keepGenerations, policy));
    const held = readdirSync(store).filter(name => /^[0-9a-f]{64}$/.test(name)).sort();
    const want = parts(release).concat(release > 1 ? parts(release - 1) : []).map(part => part.sha256).sort();
    if (JSON.stringify(held) !== JSON.stringify(want)) return `PC after release ${release}: ${held.length} parts are kept, expected the ${want.length} of this release and the one before`;
  }
  if (!existsSync(join(store, 'my-notes.txt')) || !existsSync(join(store, 'my-folder'))) return "PC: a file or folder of the person was removed";
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REMEDY-RETENTION',
  title: 'Five-release retention ceiling, live references, orphan grace and fail-closed',
  async run(ctx) {
    const versionRoot = join(ctx.universeRoot, 'pc-versions');
    mkdirSync(versionRoot, { recursive: true });
    const proc = Bun.spawn({ cmd: [process.execPath, 'src/ux-sim/sim-world/desktop/retention-release-fixture.ts', versionRoot], cwd: process.cwd(), env: { PATH: process.env.PATH, HOME: versionRoot, ELANOUS_TEST_HOME: versionRoot, NODE_ENV: 'test' }, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (exit !== 0 || !stdout.includes('five version updates retained the current and previous release')) return { ok: false, diff: `version cleanup failed: ${stderr || stdout}` };
    const signed = await signedRetention();
    if (signed !== null) return { ok: false, diff: signed };
    const cfg = retentionConfig();
    const now = Date.parse('2026-12-19T00:00:00Z');
    const old = '2026-11-01T00:00:00Z';
    const versions = Array.from({ length: 8 }, (_, i) => `0.4.${i + 9}`);
    const objects: StoredObject[] = versions.map(v => ({ name: `releases/${v}/app.zip`, updated: old }));
    const plan = planReleaseRetention(objects, new Set(['0.4.9', '0.4.16']), cfg, now);
    const kept = plan.decisions.filter(d => d.action === 'keep').map(d => d.name);
    const deleted: string[] = [];
    const receipts: string[] = [];
    let state: ObservationState | null = null;
    const io = { remove: async (n: string) => { deleted.push(n); }, writeReceipt: async (_n: string, b: string) => { receipts.push(b); }, observations: {
      read: async () => ({ state, generation: state ? '1' : '0' }),
      write: async (_scope: string, value: ObservationState) => { state = value; },
    } };
    const result = await runRetention(plan, io, true, new Date(now), cfg.receiptsPrefix, cfg.orphanGraceMs);
    if (cfg.keepReleases !== 5 || kept.length !== 5 || !kept.includes('releases/0.4.9/app.zip') || deleted.length !== 0 || result.grace.length !== 3 || result.failed.length || receipts.length !== 1) return { ok: false, diff: `ceiling: ${JSON.stringify({ kept, deleted, result })}` };
    const grace = planReleaseRetention(objects.map(o => o.name.includes('0.4.10/') ? { ...o, updated: '2026-12-18T00:00:00Z' } : o), new Set(['0.4.9', '0.4.16']), cfg, now);
    if (grace.decisions.find(d => d.name.includes('0.4.10/'))?.action !== 'grace') return { ok: false, diff: 'fresh orphan did not receive grace' };
    const refused = planReleaseRetention(objects, new Set(), cfg, now);
    const partRefused = planPartRetention([], new Set(), cfg, now, 'feed/doctor-remedy/', 'manifest.json');
    if (!refused.refused || !partRefused.refused) return { ok: false, diff: 'missing live references must refuse deletion' };
    const pc = pcKeepsTwo(join(ctx.universeRoot, 'pc-parts'));
    if (pc !== null) return { ok: false, diff: pc };
    const updates = updateBackups(join(ctx.universeRoot, 'pc-update-bin'));
    if (updates !== null) return { ok: false, diff: updates };
    ctx.recorder.event('desktop.doctor-remedy.retention', { kept: kept.length, deleted: deleted.length, receipt: receipts.length, failClosed: true });
    return { ok: true };
  },
}];
