import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { gcloudIdentityArgs, gcloudUpload, loadFeedPolicy, missingRights, requireRights, resolveUploadIdentity } from '../../../../scripts/release-loop/desktop-feed-publish.js';
import { publishConfig, upload } from '../../../../scripts/release-loop/doctor-remedy-publish.js';
import type { SimWorldScenario } from '../types.js';

const id = 'RELEASE-BUCKET-ONE-IDENTITY', repo = resolve(import.meta.dir, '../../../..');

/** 12-30 06:41: the install part was built for sixteen minutes and then refused, because that one step wrote as whoever gcloud had active. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Every release step writes to the bucket as the operating account and asks before it builds',
  async run({ universeRoot, recorder, seed }) {
    const policy = loadFeedPolicy(), names = policy.upload_identity!, own = names.automation!;
    const robot = `sim-operations-${seed}@example-proj.iam.gserviceaccount.com`, publisher = 'sim-publisher@example-proj.iam.gserviceaccount.com', person = 'owner@example.com';
    const home = join(universeRoot, 'home'), folder = join(home, '.config/sim-operations'), seats = join(home, 'seat-state'), log = join(home, 'calls'), bin = join(home, 'bin');
    for (const dir of [folder, bin, join(seats, own.file, '..')]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(folder, 'credentials.db'), '');
    writeFileSync(join(seats, own.file), `# who\n${own.account_key}=${robot}\n${own.folder_key}=.config/sim-operations        # under HOME\n`);
    const config = { release: { desktopFeed: { uploadAccount: person, uploadServiceAccount: publisher } } };
    const read = (path: string) => path.split('.').reduce<any>((value, key) => value?.[key], config);
    const who = () => resolveUploadIdentity(policy, { HOME: home, ELANOUS_SEAT_STATE: seats }, read);
    const wrong = (what: string, seen: unknown) => ({ ok: false as const, reason: what, diff: `${what}: ${JSON.stringify(seen)}` });

    // The two ways a release writes: the app feed (Windows, Mac, notes) and the install parts.
    const calls: { args: string[]; folder?: string; other: boolean }[] = [];
    const note = (args: string[], env?: Record<string, string | undefined>) => calls.push({ args, folder: env?.CLOUDSDK_CONFIG, other: !env || env.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT !== undefined || !('CLOUDSDK_CORE_ACCOUNT' in env) });
    const identity = who(), object = { file: 'f', object: 'feed/x', cacheControl: 'c' };
    await gcloudUpload(policy, object, (_command, args, _cwd, _ms, env) => { note(args, env); return { status: 0, stdout: '', stderr: '' }; }, identity);
    upload({ publish: publishConfig().publish, manifestName: 'm', partFile: 'p', cache: 'c', manifestFile: 'm', work: home, github: false, as: { args: gcloudIdentityArgs(identity), env: identity.env } },
      (_command, args, _input, env) => { note(args, env); return ''; });
    recorder.event('bucket.writes', { calls, warnings: identity.warnings });
    const asked = [`--account=${robot}`, `--impersonate-service-account=${publisher}`];
    if (calls.length !== 3 || calls.some(c => c.folder !== folder || c.other || asked.some(flag => !c.args.includes(flag)))) return wrong('a write did not go by the operating account', calls);
    if (identity.warnings.length) return wrong('the usual road was reported as a fallback', identity.warnings);

    // «May I write?» by the same road.
    const token = 'sim-token', asks: string[] = [];
    const gcloud = (_command: string, args: string[]) => { asks.push(args.join(' ')); return { status: 0, stdout: `${token}\n`, stderr: '' }; };
    const holds = (permissions: string[]) => async (url: URL, init?: RequestInit) => { asks.push(`${url} ${new Headers(init?.headers).get('authorization')}`); return Response.json({ permissions }); };
    const all = await missingRights(policy, identity, gcloud, holds(names.rights!.needed)), some = await missingRights(policy, identity, gcloud, holds(names.rights!.needed.slice(1)));
    const refused = await requireRights(policy, identity, gcloud, holds([])).then(() => '', String);
    const lines: string[] = [];
    await requireRights(policy, identity, gcloud, async () => { throw new Error('no line'); }, line => lines.push(line));
    recorder.event('bucket.rights', { all, some, refused, lines });
    if (all.missing.length || some.missing.join() !== names.rights!.needed[0] || !refused.includes('upload-not-allowed') || refused.includes(token)) return wrong('the bucket was not believed about the rights', { all, some, refused });
    if (lines.length !== 1 || !lines[0]!.includes('no line')) return wrong('a bucket out of reach was not said, or stopped the work', lines);
    if (!asked.every(flag => asks[0]!.includes(flag)) || !asks[1]!.includes(`/${policy.bucket.replace('gs://', '')}/iam/testPermissions?`) || !asks[1]!.includes(`Bearer ${token}`)) return wrong('the question went by another road than the upload', asks.map(a => a.replaceAll(token, '<token>')));

    // The two programs themselves, with a gcloud that refuses the token and lists an empty bucket.
    writeFileSync(join(bin, 'gcloud'), `#!/bin/sh\necho "$CLOUDSDK_CONFIG $*" >> '${log}'\n[ "$1" = auth ] && { echo 'refused by the cloud' >&2; exit 1; }\necho '[]'\n`, { mode: 0o755 });
    const program = (script: string, args: string[]) => spawnSync(process.execPath, [join(repo, 'scripts/release-loop', script), ...args], { cwd: repo, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, HOME: home, ELANOUS_SEAT_STATE: seats, [names.service_account_env]: publisher, PATH: `${bin}${delimiter}${process.env.PATH}`, HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9' } });
    const parts = program('doctor-remedy-publish.ts', ['--package', join(home, 'not-built.tgz'), '--min-app', '0.4.33']);
    const swept = program('release-retention.ts', ['--scope', 'feed']);
    const said = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    recorder.event('bucket.programs', { parts: parts.status, swept: swept.status, said });
    if (parts.status === 0 || !parts.stderr.includes('refused by the cloud') || parts.stderr.includes('not-built.tgz')) return wrong('the install part was not stopped before its build', parts.stderr.slice(-600));
    if (said.length !== 2 || !said[1]!.includes('storage ls') || said.some(line => !line.startsWith(folder) || asked.some(flag => !line.includes(flag)))) return wrong('a program wrote or read by another road', { said, err: swept.stderr.slice(-400) });

    // The folder is gone at 04:00: today's road, said in one line.
    renameSync(folder, `${folder}.gone`);
    const without = who();
    recorder.event('bucket.fallback', { ...without });
    if (without.account !== person || without.env || without.source.account !== 'config' || without.warnings.length !== 1 || !without.warnings[0]!.includes('is not here')) return wrong('a missing folder was silent, or changed the old road', without);
    return { ok: true };
  },
}];
