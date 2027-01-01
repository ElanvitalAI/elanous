// Done-when: A GCP spot is launched with a notice of 120 s, and its watch hears the change on one open connection instead of a question each second.
// Done-when: A connection that breaks, or a server that does not wait, brings the question each second back · maintenance is still heard.
// Done-when: A spot launched before this says 30 s, because its launch did not ask for more.
// The launch door, the watch and curl are real; a local server answers for the metadata server. How it waits was read on a real spot on 12-23.
import { afterAll, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSpotPolicy, offerArg } from './spot-workers.js';

const root = mkdtempSync(join(tmpdir(), 'gcp-notice-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (bin: string, name: string, body: string): void => { mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 }); };

test('the launch asks for 120 seconds, for a spot only', () => {
  const p = loadSpotPolicy(), bin = join(root, 'launch-bin'), args = join(root, 'args'), key = join(root, 'key');
  writeFileSync(key, 'made-up'); writeFileSync(`${key}.pub`, 'ssh-ed25519 made-up');
  put(bin, 'eln', `[[ $1 == --version ]] && { echo ${'a'.repeat(40)}; exit; }; echo "export ${p.providers.joinKeySecret}='made-up'"`);
  put(bin, 'aws', 'case "$1 $2" in "s3 cp") cat >/dev/null ;; "s3 presign") echo https://example.invalid/join ;; esac');
  put(bin, 'gcloud', `printf '%s\\n' "$@" > "${args}"; echo "1 192.0.2.1"`);
  const launch = (market: string): string[] => {
    const offer = p.offers.find(o => o.provider === 'gcp' && o.market === market)!;
    const r = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', market === 'spot' ? 'spot-gcp-sim' : 'fixed-gcp-sim', JSON.stringify({ ...offerArg(offer, p), ...(market === 'spot' ? {} : { fixed: true }), sshKey: key, meshPeers: [] })],
      { encoding: 'utf8', env: { ...process.env, HOME: root, ELANOUS_CLOUD_CLI_DIR: bin, PATH: `${bin}:${process.env.PATH}` } });
    if (r.status !== 0) throw Error(r.stderr.slice(-400));
    return readFileSync(args, 'utf8').split('\n');
  };
  expect(launch('spot')).toEqual(expect.arrayContaining(['--provisioning-model=SPOT', '--preemption-notice-duration=120s', '--metadata=elanous-notice-sec=120']));
  // SPOT-GCP-NO-ACCOUNT: a rented machine carries no account of the project, unless the operating value brings the old way back.
  expect(launch('spot')).toEqual(expect.arrayContaining(['--no-service-account', '--no-scopes']));
  p.providers.gcp.spotAccount = 'default';
  expect(launch('spot')).not.toContain('--no-service-account');
});

type Server = { value: string; etag: string; left?: string; maintenance: string; how: 'waits' | 'breaks' | 'answers at once'; asked: number; waits: number; change?: () => void };
/** Runs the watch until its notice is there. `during` changes the server after a while in which nothing happens. */
async function watch(name: string, given: Partial<Server>, during: (s: Server) => void) {
  const s: Server = { value: 'FALSE', etag: 'e1', maintenance: 'NONE', how: 'waits', asked: 0, waits: 0, ...given };
  const said = () => new Response(s.value, { headers: { ETag: s.etag } });
  const web = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, async fetch(q) {
    const u = new URL(q.url), what = u.pathname.split('/instance/')[1];
    if (what === 'maintenance-event') return new Response(s.maintenance);
    if (what === 'attributes/elanous-notice-sec') return s.left ? new Response(s.left) : new Response('no', { status: 404 });
    if (!u.searchParams.has('wait_for_change')) { s.asked++; return said(); }
    s.waits++;
    if (s.how === 'breaks') return new Response('', { status: 503 });
    if (u.searchParams.get('last_etag') === s.etag && s.how === 'waits') await new Promise<void>(r => { s.change = r; });
    return said();
  } });
  const home = join(root, name), bin = join(home, 'bin'), file = join(home, '.elanous/spot/notice.json');
  put(bin, 'curl', `exec ${Bun.which('curl')} "\${@/metadata.google.internal/127.0.0.1:${web.port}}"`);
  const p = spawn('bash', ['scripts/res/spot-notice-watch.sh', name, 'gcp', 'live', '0.2'], { stdio: 'ignore', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  try {
    await Bun.sleep(3000);
    const quiet = { asked: s.asked, waits: s.waits, notice: existsSync(file) }, at = Date.now();
    during(s);
    while (!existsSync(file)) { if (Date.now() - at > 10_000) throw Error('no notice'); await Bun.sleep(10); }
    const ms = Date.now() - at, n = JSON.parse(readFileSync(file, 'utf8')) as { reason: string; noticeAt: string; goneBy: string };
    return { quiet, ms, reason: n.reason, left: Math.round((Date.parse(n.goneBy) - Date.parse(n.noticeAt)) / 1000) };
  } finally { p.kill('SIGKILL'); s.change?.(); web.stop(true); }
}
const reclaim = (s: Server): void => { s.value = 'TRUE'; s.etag = 'e2'; s.change?.(); };

test('the change is heard at once on the open connection, and the time left is what the launch asked for', async () => {
  const r = await watch('hears', { left: '120' }, reclaim);
  expect(r.quiet.asked).toBeLessThanOrEqual(1); expect(r.quiet.waits).toBeLessThanOrEqual(2); expect(r.quiet.notice).toBe(false);
  expect(r).toMatchObject({ reason: 'spot-preempt', left: 120 }); expect(r.ms).toBeLessThan(2000);
}, 30_000);

for (const how of ['breaks', 'answers at once'] as const) test(`a connection that ${how}: the question comes back, and an old spot says 30 seconds`, async () => {
  const r = await watch(how.replaceAll(' ', '-'), { how }, reclaim);
  expect(r.quiet.asked).toBeGreaterThan(3); expect(r.quiet.waits).toBeLessThanOrEqual(2);
  expect(r).toMatchObject({ reason: 'spot-preempt', left: 30 });
}, 30_000);

test('maintenance is heard while the connection waits', async () => {
  expect(await watch('maintenance', {}, s => { s.maintenance = 'TERMINATE_ON_HOST_MAINTENANCE'; })).toMatchObject({ reason: 'maintenance', left: 60 });
}, 30_000);
