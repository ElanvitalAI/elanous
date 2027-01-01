import { execFile, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt } from '../../git-fs/smart-run.js';
import { runtimeRoot } from '../../instance/cli-bin.js';
import type { SpotJob } from './spot-jobs.js';
import { seatStateRoot } from '../../seat/seat-identity.js';

function gatewayRow(host: string, seat: string) {
  const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
  const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const row = loadFleet(resRoot(seat)).workers.reverse().find(w => w.host === host);
  if (!row || row.fixed || row.market !== 'spot' || !('transport' in row) || row.transport !== 'gateway') return null;
  return row;
}

export function gatewayHost(host: string, seat = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()) {
  const row = gatewayRow(host, seat);
  if (row && !row.instanceId) throw Error('Missing gateway instance');
  return row?.instanceId ?? null;
}

/** The commit whose whole history that spot took at boot. A job for it needs only what is newer. */
export function gatewayBase(host: string, seat = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()) {
  const row = gatewayRow(host, seat);
  return row?.holdsSource && row.hqSha && /^[0-9a-f]{40}$/.test(row.hqSha) ? row.hqSha : null;
}

/** On the spot: a job's repository reads the older commits from the mirror this machine made at boot. */
export function lendSource(repo: string, job: Pick<SpotJob, 'base'>, home = homedir()) {
  if (!job.base) return;
  const { source_mirror: mirror } = parse(readFileSync(join(runtimeRoot(), 'graphs/policies/spot-pull.yaml'), 'utf8')) as { source_mirror: string };
  const git = join(home, mirror);
  if (!/^[0-9a-f]{40}$/.test(job.base) || gitText(git, ['cat-file', '-t', job.base]) !== 'commit') throw Error('Missing spot source');
  writeFileSync(gitText(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'objects/info/alternates']), join(git, 'objects') + '\n');
}

export function gitText(repo: string, args: string[]) {
  const r = gitAt(repo)(args);
  if (r.status !== 0) throw Error('Spot git failed: ' + args[0]);
  return args.includes('-z') ? r.stdout : r.stdout.trim();
}

export function bundleHash(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export type JobInput = Pick<SpotJob, 'capsule' | 'requirements' | 'risk' | 'id' | 'target' | 'host' | 'head' | 'kind' | 'steps' | 'budget' | 'ref'>;
export interface SpotResult {
  job: SpotJob; expired: boolean;
  result: null | { receipt: unknown; seat: string; artifact?: { sha256: string } };
}

function relayConfig() {
  const read = (name: string) => readFileSync(new URL('../../../graphs/policies/' + name + '.yaml', import.meta.url), 'utf8');
  const config = read('spot-pull');
  const p = parse(config);
  const { loadSpotPolicy } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
  const policy = loadSpotPolicy();
  const admin = policy.gateway?.admin;
  if (!admin || !/^([a-z_][a-z0-9_-]*@)?[a-zA-Z0-9][\w.-]*$/.test(admin)) throw Error('Missing spot relay admin host');
  // Fixed words of the policy, none of them a path that climbs or a sign the shell of the relay would read.
  for (const command of [p.admin_cli, p.read_cli, p.read_store])
    if (typeof command !== 'string' || !/^[\w~./-]+( [\w~./-]+)*$/.test(command) || command.includes('..')) throw Error('Invalid relay CLI path');
  return { config, p, admin, policy };
}

type Run = (cmd: string, args: string[], input?: string) => string;
/** One private bucket: HQ puts and gets with its own login, a spot only through an address signed for one object, one verb and a time. */
interface JobFiles {
  checkPrivate(): void; put(file: string, key: string): void; get(key: string, file: string): void;
  sign(key: string, method: 'GET' | 'PUT', durationMs: number): string;
}

function gcsFiles(run: Run): JobFiles {
  const signer = process.env.ELANOUS_SPOT_GCS_SIGNER, storage = process.env.ELANOUS_SPOT_GCS_BUCKET;
  if (storage && !/^gs:\/\/[a-z0-9][a-z0-9.-]+$/.test(storage)) throw Error('Missing private spot bucket');
  const at = (key: string) => {
    if (!storage) throw Error('Missing private spot bucket');
    return storage + '/spot-cells/' + key;
  };
  return {
    checkPrivate() {
      if (!storage) throw Error('Missing private spot bucket');
      if (run('gcloud', ['storage', 'buckets', 'describe', storage, '--format=value(public_access_prevention)']) !== 'enforced') throw Error('Private spot bucket required');
    },
    put(file, key) { run('gcloud', ['storage', 'cp', file, at(key)]); },
    get(key, file) { run('gcloud', ['storage', 'cp', at(key), file]); },
    sign(key, method, durationMs) {
      if (!signer) throw Error('Missing GCS signing identity');
      return run('gcloud', ['storage', 'sign-url', at(key), '--http-verb=' + method,
        '--duration=' + Math.ceil(durationMs / 1000) + 's', '--impersonate-service-account=' + signer, '--format=value(signed_url)']);
    },
  };
}

// SPOT-PULL-FILES-S3: the bucket HQ already sends the source of every spot through, so no new bucket and no signing account.
function s3Files(bucket: string, region: string, keepDays: number, run: Run): JobFiles {
  if (!/^[a-z0-9][a-z0-9.-]+$/.test(bucket) || !/^[a-z0-9-]+$/.test(region)) throw Error('Missing private spot bucket');
  const at = (key: string) => `s3://${bucket}/spot-cells/${key}`;
  const copy = (from: string, to: string) => run('aws', ['s3', 'cp', from, to, '--region', region, '--sse', 'AES256', '--only-show-errors']);
  // No job lives as long as the source bundles are kept, so what is older than that here belongs to nobody. A new job never waits on this.
  const dropOld = () => {
    try {
      const before = new Date(Date.now() - keepDays * 86_400_000).toISOString();
      const old = JSON.parse(run('aws', ['s3api', 'list-objects-v2', '--bucket', bucket, '--region', region, '--prefix', 'spot-cells/', '--query', `Contents[?LastModified<'${before}'].Key`, '--output', 'json']) || '[]') as string[] | null;
      for (const key of (old ?? []).filter(k => /^spot-cells\/[\w.-]+\/(source|result|checkpoint)$/.test(k)).slice(0, 100)) run('aws', ['s3', 'rm', `s3://${bucket}/${key}`, '--region', region, '--only-show-errors']); // not-policy: one delete call each, the next job takes the rest
    } catch { /* the next job tries again */ }
  };
  return {
    checkPrivate() {
      const shut = JSON.parse(run('aws', ['s3api', 'get-public-access-block', '--bucket', bucket, '--region', region, '--query', 'PublicAccessBlockConfiguration', '--output', 'json'])) as Record<string, boolean>;
      if (!['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'].every(k => shut?.[k] === true)) throw Error('Private spot bucket required');
    },
    put(file, key) { copy(file, at(key)); dropOld(); },
    get(key, file) { run('aws', ['s3', 'cp', at(key), file, '--region', region, '--only-show-errors']); },
    sign(key, method, durationMs) {
      // The CLI signs only GET. HQ's own login signs both here and never leaves this process.
      const c = JSON.parse(run('aws', ['configure', 'export-credentials', '--format', 'process'])) as { AccessKeyId: string; SecretAccessKey: string; SessionToken?: string };
      return signS3({ bucket, region, key: 'spot-cells/' + key, method, seconds: Math.ceil(durationMs / 1000), accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.SessionToken });
    },
  };
}

/** An address of one S3 object for one verb (AWS Signature Version 4, query form). */
export function signS3(o: { bucket: string; region: string; key: string; method: 'GET' | 'PUT'; seconds: number; accessKeyId: string; secretAccessKey: string; sessionToken?: string }, now = new Date()): string {
  if (!(o.seconds >= 1 && o.seconds <= 604_800)) throw Error('Invalid signed time'); // not-policy: S3 itself refuses more than seven days
  const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  const host = `${o.bucket}.s3.${o.region}.amazonaws.com`, path = '/' + o.key.split('/').map(enc).join('/');
  const time = now.toISOString().replace(/[-:]|\.\d+/g, ''), day = time.slice(0, 8), scope = `${day}/${o.region}/s3/aws4_request`;
  const query = Object.entries({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${o.accessKeyId}/${scope}`, 'X-Amz-Date': time,
    'X-Amz-Expires': String(o.seconds), ...(o.sessionToken ? { 'X-Amz-Security-Token': o.sessionToken } : {}), 'X-Amz-SignedHeaders': 'host' })
    .map(([k, v]) => enc(k) + '=' + enc(v)).join('&');
  const canonical = [o.method, path, query, 'host:' + host, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const mac = (key: string | Buffer, s: string) => createHmac('sha256', key).update(s).digest();
  const key = [day, o.region, 's3', 'aws4_request'].reduce<string | Buffer>((k, part) => mac(k, part), 'AWS4' + o.secretAccessKey);
  const text = ['AWS4-HMAC-SHA256', time, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  return `https://${host}${path}?${query}&X-Amz-Signature=${mac(key, text).toString('hex')}`;
}

/** What the relay runs to answer one question: its store opened read-only, one row, the same shape as `grant spot result`. */
export function readResult(store: string, id: string): string {
  return `const { Database } = require('bun:sqlite');
const db = new Database(require('node:path').resolve(process.env.HOME, ${JSON.stringify(store)}), { readonly: true });
const r = db.query('SELECT envelope,result,deadline,heartbeat,checkpoint FROM spot_jobs WHERE id=?').get(${JSON.stringify(id)});
if (!r) throw Error('Unknown spot job');
const read = s => s ? JSON.parse(s) : null;
console.log(JSON.stringify({ job: read(r.envelope), result: read(r.result), expired: r.deadline <= Date.now(), heartbeat: read(r.heartbeat), checkpoint: read(r.checkpoint) }));
`;
}

/** What the relay runs to tell of a leaving server: its store opened read-only and looked at every `everySec`, until a machine has a notice
 *  that HQ does not have yet (`known`) or `holdSec` is over. One small program for all of them, and it ends by itself when HQ is gone. */
export function readNotices(store: string, known: readonly string[], everySec: number, holdSec: number): string {
  return `const { Database } = require('bun:sqlite');
const db = new Database(require('node:path').resolve(process.env.HOME, ${JSON.stringify(store)}), { readonly: true });
const all = db.query('SELECT instance,notice FROM expected_cells WHERE notice IS NOT NULL AND expires>?');
const known = new Set(${JSON.stringify(known)}), end = Date.now() + ${holdSec * 1000};
(async () => {
  for (;;) {
    const found = all.all(Date.now()).filter(r => !known.has(r.instance));
    if (found.length || Date.now() >= end) return console.log(JSON.stringify(found.map(r => ({ instance: r.instance, notice: JSON.parse(r.notice) }))));
    await new Promise(r => setTimeout(r, ${everySec * 1000}));
  }
})();
`;
}

/** The relay's account and the command that asks it for notices, for a connection that stays open (relay-notices.ts). */
export function noticeAsk(everySec: number, holdSec: number): { admin: string; script(known: readonly string[]): string } {
  const { p, admin } = relayConfig();
  return { admin, script: known => `${p.read_cli} <<'ASK'\n${readNotices(p.read_store, known, everySec, holdSec)}ASK` };
}

/** `seconds` = a shorter limit for one call than the policy's io_seconds. */
export function hqGateway(seconds = Infinity) {
  const { config, p, admin, policy } = relayConfig();
  function run(cmd: string, args: string[], input?: string) {
    const r = spawnSync(cmd, args, { input, encoding: 'utf8', timeout: Math.max(1, Math.min(p.io_seconds, 600, seconds)) * 1000,
      maxBuffer: Math.min(32 << 20, p.max_body_bytes * 2) });
    if (r.status !== 0) throw Error('Spot transport failed: ' + cmd);
    return args.includes('-z') ? r.stdout : r.stdout.trim();
  }
  const remote = (op: string, data: object) => JSON.parse(run('ssh',
    ['-oBatchMode=yes', admin, p.admin_cli + ' grant spot ' + op], JSON.stringify(data)));
  const files = policy.gateway?.store === 's3' ? s3Files(policy.providers.joinBucket, policy.providers.joinRegion, policy.providers.source.keepDays, run) : gcsFiles(run);
  return {
    enqueue(repo: string, input: JobInput, main: string) {
      const { id, head, budget } = input;
      if (!/^[\w.-]+$/.test(id) || ![head, main].every(h => /^[0-9a-f]{40}$/.test(h))) throw Error('Invalid spot refs');
      const stamp = { version: JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version,
        policyHash: createHash('sha256').update(config).digest('hex') };
      if (input.kind === 'browser' || input.kind === 'heal-recipe' || (input.kind === 'review' && 'prompt' in (input.steps[0] as object))) {
        const job = { ...input, ...stamp, main, deadline: Date.now() + budget, bundle_url: '', sha256: stamp.policyHash };
        if (remote('enqueue', job).id !== id) throw Error('Spot enqueue mismatch');
        return;
      }
      files.checkPrivate();
      const dir = mkdtempSync(join(tmpdir(), 'spot-hq-'));
      const file = join(dir, 'source.bundle'), prefix = id;
      const refs = [...new Set([head, main])].map(h => ['refs/spot/' + id + '/' + h, h] as const);
      const git = (...args: string[]) => gitText(repo, args);
      try {
        for (const [ref, h] of refs) git('update-ref', ref, h);
        // Nothing newer than the spot's own source would be an empty bundle, which git refuses: then the whole history goes, as before.
        const held = gatewayBase(input.host);
        const base = held && git('rev-list', '--max-count=1', head, main, '^' + held) ? held : null;
        git('bundle', 'create', file, ...refs.map(([ref]) => ref), ...(base ? ['^' + base] : []));
        files.put(file, prefix + '/source');
        const job = { ...input, main, deadline: Date.now() + budget, bundle_url: files.sign(prefix + '/source', 'GET', budget),
          sha256: bundleHash(file), ...stamp, ...(base ? { base } : {}),
          ...(['fleet-goal', 'land-repair', 'rail-canary', 'mission'].includes(input.kind) ? { upload: files.sign(prefix + '/result', 'PUT', budget),
            save: files.sign(prefix + '/checkpoint', 'PUT', budget), resume: files.sign(prefix + '/checkpoint', 'GET', budget) } : {}) };
        if (remote('enqueue', job).id !== id) throw Error('Spot enqueue mismatch');
      } finally {
        rmSync(dir, { recursive: true, force: true });
        for (const [ref, h] of refs) git('update-ref', '-d', ref, h);
      }
    },
    result(id: string): SpotResult {
      if (!/^[\w.-]+$/.test(id)) throw Error('Invalid spot job');
      return JSON.parse(run('ssh', ['-oBatchMode=yes', admin, p.read_cli], readResult(p.read_store, id)));
    },
    /** HQ no longer wants it: its worker stops it and is free. */
    cancel(id: string) {
      if (!/^[\w.-]+$/.test(id)) throw Error('Invalid spot job');
      remote('event', { id, event: 'cancel' });
    },
    download(id: string, file: string, digest: string) {
      if (!/^[\w.-]+$/.test(id)) throw Error('Invalid spot job');
      files.get(id + '/result', file);
      if (bundleHash(file) !== digest) throw Error('Spot result digest mismatch');
    },
  };
}

// Fixed relay administration only; no command text comes from a Windows job.
export function officeGateway(op: 'enqueue' | 'result' | 'event', input: object, signal: AbortSignal): Promise<unknown> {
  if (!['enqueue', 'result', 'event'].includes(op)) throw Error('Invalid office operation');
  const { config, p, admin } = relayConfig();
  signal.throwIfAborted();
  const data = op === 'enqueue' ? { ...input, bundle_url: '',
    version: JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version,
    policyHash: createHash('sha256').update(config).digest('hex'),
    sha256: createHash('sha256').update(config).digest('hex') } : input;
  return new Promise((resolve, reject) => {
    const child = execFile('ssh', ['-oBatchMode=yes', admin, p.admin_cli + ' grant spot ' + op], {
      signal, timeout: Math.max(1, Math.min(p.io_seconds, 600)) * 1000,
      maxBuffer: Math.min(32 << 20, p.max_body_bytes * 2), encoding: 'utf8',
    }, (error, stdout) => {
      if (error) return reject(Error('Office relay unavailable'));
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('Invalid office relay reply')); }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(data));
  });
}
