import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { gitAt } from '../../git-fs/smart-run.js';
import type { SpotJob } from './spot-jobs.js';
import { seatStateRoot } from '../../seat/seat-identity.js';

export function gatewayHost(host: string, seat = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot()) {
  const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
  const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const row = loadFleet(resRoot(seat)).workers.reverse().find(w => w.host === host);
  if (!row || row.fixed || row.market !== 'spot' || !('transport' in row) || row.transport !== 'gateway') return null;
  if (!row.instanceId) throw Error('Missing gateway instance');
  return row.instanceId;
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
  const policy = loadSpotPolicy() as { gateway?: { admin: string } };
  const admin = policy.gateway?.admin;
  if (!admin || !/^[a-zA-Z0-9][\w.-]*$/.test(admin)) throw Error('Missing spot relay admin host');
  if (!/^~\/[\w./-]+$/.test(p.admin_cli) || p.admin_cli.includes('..')) throw Error('Invalid relay CLI path');
  return { config, p, admin };
}

/** `seconds` = a shorter limit for one call than the policy's io_seconds. */
export function hqGateway(seconds = Infinity) {
  const { config, p, admin } = relayConfig();
  const signer = process.env.ELANOUS_SPOT_GCS_SIGNER;
  const storage = process.env.ELANOUS_SPOT_GCS_BUCKET;
  if (storage && !/^gs:\/\/[a-z0-9][a-z0-9.-]+$/.test(storage)) throw Error('Missing private spot bucket');
  const bucket = storage + '/spot-cells/';
  function run(cmd: string, args: string[], input?: string) {
    const r = spawnSync(cmd, args, { input, encoding: 'utf8', timeout: Math.max(1, Math.min(p.io_seconds, 600, seconds)) * 1000,
      maxBuffer: Math.min(32 << 20, p.max_body_bytes * 2) });
    if (r.status !== 0) throw Error('Spot transport failed: ' + cmd);
    return args.includes('-z') ? r.stdout : r.stdout.trim();
  }
  const remote = (op: string, data: object) => JSON.parse(run('ssh',
    ['-oBatchMode=yes', admin, p.admin_cli + ' grant spot ' + op], JSON.stringify(data)));
  function sign(path: string, method: 'GET' | 'PUT', duration: number) {
    if (!signer) throw Error('Missing GCS signing identity');
    return run('gcloud', ['storage', 'sign-url', path, '--http-verb=' + method,
      '--duration=' + Math.ceil(duration / 1000) + 's', '--impersonate-service-account=' + signer, '--format=value(signed_url)']);
  }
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
      if (!storage) throw Error('Missing private spot bucket');
      if (run('gcloud', ['storage', 'buckets', 'describe', storage!, '--format=value(public_access_prevention)']) !== 'enforced')
        throw Error('Private spot bucket required');
      const dir = mkdtempSync(join(tmpdir(), 'spot-hq-'));
      const file = join(dir, 'source.bundle'), prefix = bucket + id;
      const refs = [...new Set([head, main])].map(h => ['refs/spot/' + id + '/' + h, h] as const);
      const git = (...args: string[]) => gitText(repo, args);
      try {
        for (const [ref, h] of refs) git('update-ref', ref, h);
        git('bundle', 'create', file, ...refs.map(([ref]) => ref));
        run('gcloud', ['storage', 'cp', file, prefix + '/source']);
        const job = { ...input, main, deadline: Date.now() + budget, bundle_url: sign(prefix + '/source', 'GET', budget),
          sha256: bundleHash(file), ...stamp,
          ...(['fleet-goal', 'land-repair', 'rail-canary', 'mission'].includes(input.kind) ? { upload: sign(prefix + '/result', 'PUT', budget),
            save: sign(prefix + '/checkpoint', 'PUT', budget), resume: sign(prefix + '/checkpoint', 'GET', budget) } : {}) };
        if (remote('enqueue', job).id !== id) throw Error('Spot enqueue mismatch');
      } finally {
        rmSync(dir, { recursive: true, force: true });
        for (const [ref, h] of refs) git('update-ref', '-d', ref, h);
      }
    },
    result(id: string): SpotResult { return remote('result', { id }); },
    download(id: string, file: string, digest: string) {
      if (!storage) throw Error('Missing private spot bucket');
      if (!/^[\w.-]+$/.test(id)) throw Error('Invalid spot job');
      run('gcloud', ['storage', 'cp', bucket + id + '/result', file]);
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
