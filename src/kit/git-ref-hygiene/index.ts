import { execFile } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { hqLocalHostName } from '../../hq/hq.js';
import { prodInstanceRoot } from '../../instance/resolve.js';
import { pulseProbeHosts, resourceFacts } from '../resource-facts/index.js';
import { openPullArgs, type GitHygienePolicy, type HygieneRow, type OpenPull } from './host.js';

const exec = promisify(execFile);

export function loadGitHygienePolicy(): GitHygienePolicy {
  const policy = parse(readFileSync(resolve(import.meta.dir, '../../../graphs/policies/git-hygiene.yaml'), 'utf8')) as GitHygienePolicy;
  const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
  if (!policy.fetch.base_refs.length || !policy.fetch.base_refs.every(ref => /^refs\/heads\/[\w./-]+$/u.test(ref))
    || policy.fetch.prune !== true || policy.fetch.tag_opt !== '--no-tags'
    || !policy.fetch.open_pr_prefix.startsWith('refs/elanous/') || !policy.gate_refs.prefix.startsWith('refs/elanous/')
    || !policy.cut_turn_refs?.prefix?.startsWith('refs/elanous/')
    || policy.fetch.open_pr_prefix === policy.gate_refs.prefix
    || policy.cut_turn_refs.prefix === policy.fetch.open_pr_prefix || policy.cut_turn_refs.prefix === policy.gate_refs.prefix
    || !positive(policy.gate_refs.ttl_days) || !positive(policy.cut_turn_refs.ttl_days) || typeof policy.cut_turn_refs.delete !== 'boolean'
    || !positive(policy.deletion?.min_age_days) || !positive(policy.deletion.max_per_run)
    || !policy.deletion.keep_prefixes?.length || !/^refs\/pull\//u.test(policy.deletion.permanent_refs) || !Object.values(policy.transport).every(positive)
    || !Object.values(policy.repos).every(spec => positive(spec.ref_budget) && typeof spec.open_prs === 'boolean'
      && (!spec.forge_repo || /^[\w.-]+\/[\w.-]+$/u.test(spec.forge_repo))
      && spec.paths.every(path => path.length > 0 && !path.startsWith('/') && !path.split('/').some(segment => segment === '..' || segment === '.')))) {
    throw new Error('Invalid Git ref hygiene policy');
  }
  return policy;
}

function runHost(host: string, local: boolean, source: string, policy: GitHygienePolicy): Promise<HygieneRow[]> {
  if (!/^[a-z0-9][a-z0-9._-]*$/iu.test(host)) throw new Error('Invalid host alias');
  const args = local ? ['run', '-']
    : ['-o', 'BatchMode=yes', '-o', `ConnectTimeout=${policy.transport.connect_timeout_sec}`, '--', host, 'bun run -'];
  return new Promise((done, fail) => {
    const child = execFile(local ? process.execPath : 'ssh', args,
      { timeout: policy.transport.host_timeout_ms, maxBuffer: policy.transport.max_output_bytes }, (error, stdout) => {
        if (error) return fail(new Error(`Host command failed (${error.code ?? error.signal})`));
        try { done(JSON.parse(stdout)); } catch { fail(new Error('Host returned invalid Git hygiene results')); }
      });
    child.stdin?.on('error', () => { /* Exec callback reports a failed child. */ });
    child.stdin?.end(source);
  });
}

// Observe counts and timings in the ledger. Policy, current PR heads, and worktree
// state determine eligibility. Skips and failures are recorded as incidents for the
// operator, and the next heartbeat retries from newly measured repository state.
export async function liveGitHygiene() {
  const stateRoot = elanousStateRoot();
  if (stateRoot !== prodInstanceRoot()) return { status: 'isolated' };
  const policy = loadGitHygienePolicy();
  const at = new Date();
  const facts = resourceFacts().hosts;
  const local = hqLocalHostName() || hostname().split('.')[0]!.toLowerCase();
  const hosts = [...new Set([local, ...pulseProbeHosts(facts)])];
  // Read the canonical PR inventory once at HQ so mirror-backed workers need no forge credentials.
  const forges = [...new Set(Object.values(policy.repos).flatMap(spec => spec.forge_repo ? [spec.forge_repo] : []))];
  const inventory: Record<string, OpenPull[]> = {};
  await Promise.all(forges.map(async slug => {
    try {
      const { stdout } = await exec('gh', openPullArgs(policy.fetch.forge_host, slug), {
        env: { ...process.env, GH_PROMPT_DISABLED: '1' },
        timeout: policy.transport.command_timeout_ms,
        maxBuffer: policy.transport.max_output_bytes,
      });
      inventory[slug] = (JSON.parse(stdout) as OpenPull[][]).flat();
    } catch {
      // A host with its own forge credentials may still reconcile this repository.
      debug.log('guardian.git-hygiene', 'pr-inventory-unavailable', { slug }, { level: 'warn' });
    }
  }));
  const source = readFileSync(join(import.meta.dir, 'host.ts'), 'utf8')
    + `\nconsole.log(JSON.stringify(convergeGitHost(${JSON.stringify(policy)}, ${at.getTime()}, undefined, ${JSON.stringify(inventory)})));\n`;
  const results = await Promise.all(hosts.map(async host => {
    try {
      const rows = await runHost(host, host === local, source, policy);
      return rows.map(row => ({ ...row, at: at.toISOString(), host, event: row.incident ? 'git-ref-hygiene-incident' : 'git-ref-hygiene' }));
    } catch (error) {
      return [{ at: at.toISOString(), host, event: 'git-ref-hygiene-incident', status: 'error',
        incident: (error as Error).message, git_refs_over_budget: null }];
    }
  }));
  const rows = results.flat();
  const directory = join(stateRoot, 'loop-agents', 'guardian');
  mkdirSync(directory, { recursive: true });
  if (rows.length) appendFileSync(join(directory, 'git-ref-hygiene.jsonl'), rows.map(row => JSON.stringify('deleted' in row && row.deleted ? { ...row, deleted: row.deleted.length } : row) + '\n').join(''));
  const summary = {
    hosts: hosts.length,
    repositories: rows.filter(row => 'repo' in row).length,
    incidents: rows.filter(row => row.event === 'git-ref-hygiene-incident').length,
    git_refs_over_budget: rows.some(row => row.git_refs_over_budget !== null)
      ? rows.reduce((sum, row) => sum + (row.git_refs_over_budget ?? 0), 0) : null,
  };
  debug.log('guardian.git-hygiene', 'tick', summary);
  return summary;
}
