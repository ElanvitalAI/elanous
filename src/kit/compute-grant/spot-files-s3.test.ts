// Done-when: HQ hands a pull job's files over the private bucket spots already use, with addresses signed for one object, one verb and a time.
// Done-when: A result is read by one read-only look into the relay's real store; no program of the relay is started for it.
// Done-when: The relay admin may be an account at a host, and nothing a shell would read passes as its command.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadGrantPolicy, sha256 } from './policy.js';
import { readResult, signS3 } from './spot-hq.js';
import { pullPolicy, spotJobs, type SpotJob } from './spot-jobs.js';
import { GrantStore } from './store.js';

const root = mkdtempSync(join(tmpdir(), 'spot-s3-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const budget = loadGrantPolicy().spot!.ttl;
const login = { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'made/up+secret' };

test('the signed address is the one the S3 client of the runtime makes, for both verbs and with a session', () => {
  for (const method of ['GET', 'PUT'] as const) for (const sessionToken of [undefined, 'made+up/session==']) {
    const o = { bucket: 'fixture-bucket', region: 'ap-northeast-2', key: 'spot-cells/a.b_c-1/source', method, seconds: 900, ...login, sessionToken };
    const theirs = new URL(new Bun.S3Client({ ...login, sessionToken, region: o.region, bucket: o.bucket }).presign(o.key, { method, expiresIn: o.seconds }));
    const at = theirs.searchParams.get('X-Amz-Date')!.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z');
    const ours = new URL(signS3(o, new Date(at)));
    if (theirs.host === ours.host) expect(ours.searchParams.get('X-Amz-Signature')).toBe(theirs.searchParams.get('X-Amz-Signature'));
    expect(ours.pathname).toBe('/' + o.key);
    // The verb, the object and the end of its time are inside the signature.
    const other = (change: object) => new URL(signS3({ ...o, ...change }, new Date(at))).searchParams.get('X-Amz-Signature');
    for (const change of [{ method: method === 'GET' ? 'PUT' : 'GET' }, { key: 'spot-cells/other/source' }, { seconds: 901 }])
      expect(other(change)).not.toBe(ours.searchParams.get('X-Amz-Signature'));
    expect(ours.href).not.toContain('secret');
  }
  expect(() => signS3({ bucket: 'b-b', region: 'r', key: 'k', method: 'GET', seconds: 604_801, ...login })).toThrow('Invalid signed time');
});

test('a result is read from the real relay store without writing to it', () => {
  const store = join(root, 'grants.db'), db = new GrantStore(store);
  const jobs = spotJobs(db.db, pullPolicy(loadGrantPolicy().spot!));
  const job: SpotJob = { id: 'a'.repeat(32), kind: 'test-shard', host: 'spot', ref: 'r', head: 'b'.repeat(40), steps: [{ argv: ['true'] }], budget,
    deadline: Date.now() + budget, bundle_url: 'https://files.invalid/x', sha256: sha256('x'), policyHash: sha256('p'), version: 'sim' };
  jobs.admin('enqueue', job);
  const read = (id: string) => spawnSync(process.execPath, ['run', '-'], { input: readResult('grants.db', id), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } });
  const same = () => expect(JSON.parse(read(job.id).stdout)).toEqual(JSON.parse(JSON.stringify(jobs.admin('result', { id: job.id }))));
  same();
  db.db.run('UPDATE spot_jobs SET result=? WHERE id=?', [JSON.stringify({ seat: 's', receipt: { id: job.id, said: 'it’s "done"\n' } }), job.id]);
  same();
  expect(read('none').status).not.toBe(0);
  db.close();
});

test('HQ puts the source into the private bucket, asks the relay by its own command, reads the answer and drops what is old', () => {
  const bin = join(root, 'bin'), log = join(root, 'log'), repo = join(root, 'repo'); mkdirSync(bin); mkdirSync(repo);
  const put = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
  put('aws', `case "$1 $2" in
    's3api get-public-access-block') cat "${root}/shut" ;;
    's3api list-objects-v2') echo '["spot-cells/old/source","spot-source/full-x","spot-cells/a/b/c"]' ;;
    'configure export-credentials') echo '{"AccessKeyId":"AKIDEXAMPLE","SecretAccessKey":"never-shown"}' ;;
    's3 cp') [[ $3 != s3://* ]] || printf bundle > "$4" ;; esac`);
  put('ssh', `if [[ "$*" == *'grant spot enqueue' ]]; then cat > "${root}/job"; echo '{"id":"job-1"}'; else cat > "${root}/asked"; echo '{"result":null}'; fi`);
  put('gcloud', 'exit 1');
  const git = (...a: string[]) => spawnSync('git', ['-C', repo, '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...a], { encoding: 'utf8' }).stdout.trim();
  git('init', '-q'); git('commit', '-q', '--allow-empty', '-m', 'x');
  const head = git('rev-parse', 'HEAD');
  const run = (values: Record<string, string>) => {
    writeFileSync(log, '');
    return spawnSync(process.execPath, ['-e', `
      const { setOpsValue } = await import(${JSON.stringify(join(import.meta.dir, '../ops-values/door.ts'))});
      for (const [k, value] of Object.entries(${JSON.stringify(values)})) { const r = await setOpsValue({ key: 'guardian-spot-workers/gateway.yaml#gateway.' + k, value, by: 'GUARDIAN', why: 'fixture' }, { stateRoot: process.env.ELANOUS_STATE_DIR }); if (!r.ok) throw Error(JSON.stringify(r)); }
      const { hqGateway } = await import(${JSON.stringify(join(import.meta.dir, 'spot-hq.ts'))});
      const g = hqGateway();
      g.enqueue(${JSON.stringify(repo)}, { id: 'job-1', host: 'spot', target: 'i-1', head: ${JSON.stringify(head)}, ref: ${JSON.stringify(head)}, kind: 'fleet-goal', steps: [{ id: 'c' }], budget: ${budget} }, ${JSON.stringify(head)});
      g.result('job-1'); g.download('job-1', ${JSON.stringify(join(root, 'got'))}, ${JSON.stringify(sha256('bundle'))});`],
    { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: mkdtempSync(join(root, 'state-')), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SPOT_GCS_BUCKET: '', ELANOUS_SPOT_GCS_SIGNER: '' } });
  };
  const shut = (all: boolean) => writeFileSync(join(root, 'shut'), JSON.stringify({ BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: all }));
  shut(true);
  const ok = run({ admin: 'keeper@relay-host', store: 's3' });
  expect([ok.status, ok.stderr]).toEqual([0, '']);
  const said = readFileSync(log, 'utf8'), job = JSON.parse(readFileSync(join(root, 'job'), 'utf8')) as SpotJob & { upload: string; save: string };
  expect(said).toMatch(/ssh -oBatchMode=yes keeper@relay-host \S*bun \S+elanous\.mjs grant spot enqueue/);
  expect(said).not.toMatch(/gcloud|never-shown/);
  expect(said.match(/s3 rm \S+/g)).toEqual([expect.stringContaining('/spot-cells/old/source')]);
  for (const [url, name] of [[job.bundle_url, 'source'], [job.upload, 'result'], [job.save, 'checkpoint']]) expect(new URL(url!).pathname).toBe('/spot-cells/job-1/' + name);
  expect(readFileSync(join(root, 'asked'), 'utf8')).toContain('readonly: true');
  // A bucket that is not wholly shut gets nothing; the old store stays the one without the operating value; a host that is a command is refused.
  shut(false);
  expect(run({ admin: 'relay-host', store: 's3' }).stderr).toContain('Private spot bucket required');
  expect(readFileSync(log, 'utf8')).not.toContain('s3 cp');
  expect(run({ admin: 'relay-host' }).stderr).toContain('Missing private spot bucket');
  expect(run({ admin: 'a@b;id', store: 's3' }).stderr).toContain('Missing spot relay admin host');
}, 60_000);
