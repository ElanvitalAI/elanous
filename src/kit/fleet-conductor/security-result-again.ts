import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { securityResultRefusal } from '../../worker/capsule-security-result.js';

export interface SecurityRecheckInput {
  cwd: string;
  server: string;
  remote: string;
  base: string;
  commit: string;
  ref: string;
}
/** `unread`: a server or main could not be read, so nothing was judged and the same commit may be asked about again. */
export type SecurityRecheckResult = { ok: true; commit: string } | { ok: false; why: string; unread?: true };

/** The suffix belongs to the parent, not to a body-supplied SHA elsewhere in the receipt. `finished`: the body itself had ended with done.
 *  The refusal replaces that end in the receipt, so a receipt that does not name it counts as unfinished. */
export function refusedSecurityCommit(summary: string): { commit: string; ref: string; finished: boolean } | null {
  const match = /^incomplete \S+ · workspace-requires-child-harness: subagent result not exported, security files changed: [^\r\n]*? ·(?: body-end=([a-z_-]+))? refused-commit=([0-9a-f]{40}) refused-ref=(refs\/elanous\/refused\/[0-9a-f-]{36}) · turns \d+ · session [^\r\n]+$/i.exec(summary);
  return match ? { commit: match[2]!, ref: match[3]!, finished: match[1] === 'done' } : null;
}

/** Bound the entire second look, including slow local disk, outside the fleet ledger turn. */
export function securityResultAgain(input: SecurityRecheckInput): SecurityRecheckResult {
  const child = spawnSync(process.execPath, [import.meta.path, '--check'], {
    input: JSON.stringify(input), encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (child.status !== 0) return { ok: false, unread: true, why: child.error ? String(child.error) : `second look ended ${child.signal ?? child.status}` };
  try { return JSON.parse(child.stdout) as SecurityRecheckResult; }
  catch { return { ok: false, why: 'second look returned no decision' }; }
}

function check(input: SecurityRecheckInput): SecurityRecheckResult {
  if (!/^[0-9a-f]{40}$/.test(input.commit) || !/^[0-9a-f]{40}$/.test(input.base)
    || !/^refs\/elanous\/refused\/[0-9a-f-]{36}$/.test(input.ref)
    || !/^[A-Za-z0-9._@:/~-]+$/.test(input.server) || !/^[A-Za-z0-9._/-]+$/.test(input.remote)) return { ok: false, why: 'invalid pinned input' };
  const cwd = resolve(input.cwd), ref = `refs/elanous/security-recheck/${input.commit}`;
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '--no-replace-objects', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: args.includes('fetch') ? 8_000 : 1_200,
    env: { ...process.env, GIT_GRAFT_FILE: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
  let temp: string | undefined, fetching = true;
  try {
    git(cwd, 'fetch', '--no-tags', '--', input.server, `+${input.ref}:${ref}`);
    if (git(cwd, 'rev-parse', '--verify', `${ref}^{commit}`) !== input.commit) return { ok: false, why: 'server ref does not name refused commit' };
    const mainRef = `refs/elanous/security-recheck-main/${input.commit}`;
    git(cwd, 'fetch', '--no-tags', '--', input.remote, `+refs/heads/main:${mainRef}`);
    fetching = false;
    const main = git(cwd, 'rev-parse', '--verify', `${mainRef}^{commit}`);
    const objects = resolve(cwd, git(cwd, 'rev-parse', '--git-path', 'objects'));
    temp = mkdtempSync(join(tmpdir(), 'elanous-security-recheck-'));
    git(temp, 'init', '--bare', '-q');
    mkdirSync(join(temp, 'objects', 'info'), { recursive: true });
    writeFileSync(join(temp, 'objects', 'info', 'alternates'), `${objects}\n`);
    writeFileSync(join(temp, 'HEAD'), `${input.commit}\n`);
    const refusal = securityResultRefusal(temp, input.base, input.commit, {
      commitOnly: true, exactMain: main, policyPath: join(cwd, 'graphs/policies/security4-paths.yaml'),
    });
    return refusal ? { ok: false, why: refusal } : { ok: true, commit: input.commit };
  } catch (error) { return { ok: false, why: String(error).slice(0, 400), ...(fetching ? { unread: true as const } : {}) }; }
  finally { if (temp) rmSync(temp, { recursive: true, force: true }); }
}

// No top-level await: the shipped bundle `require`s this module, and a bundle refuses that.
if (import.meta.main && process.argv[2] === '--check') {
  void Bun.stdin.text().then(text => check(JSON.parse(text) as SecurityRecheckInput))
    .catch((error: unknown) => ({ ok: false, why: String(error) }))
    .then(result => console.log(JSON.stringify(result)));
}
