// HAND-PR-CHANGED-TSC-RED. The same installer runs in the remote launch shell and the local fleet driver.
// Keep state outside the checkout so add -A cannot ship it. Nested harness worktrees share the capsule's guard.
import { capsulePushValues } from './capsule-push-values.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep, win32 } from 'node:path';
import { scriptShell, type ShellAdapterDeps } from '../platform/default-shell.js';
import { GIT_LOCATION_ENV_KEYS } from '../git-fs/location-env.js';
import { enableWorktreeConfigShellLines } from '../git-fs/worktree-config-shell.js';
import { parse } from 'yaml';
import { loadRepairTargetPolicy } from './capsule-repair-target.js';
import { loadRemoteUniversePolicy } from './remote-universe.js';
import { workerFleetPolicyPath } from './fleet-policy.js';
import { BODY_RATCHETS_LINE, loadBodyCheckPolicy } from './body-ratchets.js';

const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

export const ratchetGuides = {
  'GRAPH-ADOPTION-REFS': 'Call the replacement graph and remove stale references from graph-adoption.yaml.',
  'POLICY-CONSTANTS': 'Move values to graphs/policies YAML and clamp on read.',
};

export function capsulePushSetup(): string {
  const path = workerFleetPolicyPath();
  const policy = parse(readFileSync(path, 'utf8')).drivers['child-harness'];
  const ceiling = policy.pre_push_tsc.ceiling;
  if (!Number.isSafeInteger(ceiling) || ceiling < 1) throw new Error('Invalid capsule push ceiling');
  const limit = (n: number) => {
    if (!Number.isSafeInteger(n)) throw new Error('Invalid capsule push policy');
    return Math.max(1, Math.min(n, ceiling));
  };
  const { repoUrl, fetchTimeoutS, installTimeoutS, pushTypecheckTimeoutS } = loadRemoteUniversePolicy();
  const bodyCheck = loadBodyCheckPolicy(join(dirname(path), 'capsule-rules-gate.yaml'));
  const pushValues = capsulePushValues(undefined, key => key === 'file_cap'
    ? opsNumber('fleet-conductor.yaml#foreign_pr.file_cap')
    : opsNumber('fleet-conductor.yaml#foreign_pr.extra_files'));
  const settings = {
    fileCap: pushValues.file_cap,
    extraFiles: pushValues.extra_files,
    repairRemote: loadRepairTargetPolicy(path).remote, repoUrl, fetchTimeoutS, installTimeoutS, pushTypecheckTimeoutS,
    ratchetGuides, errors: limit(policy.pre_push_tsc.errors), repairs: limit(policy.continue.max_continues),
    gitLocationEnvKeys: GIT_LOCATION_ENV_KEYS,
    // BODY-RUNS-THE-REFUSING-RATCHETS: the same list, time and halves as the check inside the body's turn (absent = the list is not run)
    ...(bodyCheck ? { beforePushListS: bodyCheck.timeoutSec, beforePushHalves: bodyCheck.halves } : {}),
  };
  const source = readFileSync(join(import.meta.dir, 'pre-push-hook.ts'), 'utf8');
  return [
    // The Git inside the Windows app has no ln and no chmod: hooks are copied there, and Git for Windows does not look at the mode.
    // Elsewhere a hook without its mode is skipped by git, so a missing chmod stays a refusal.
    'case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) windows=1 ;; *) windows= ;; esac',
    'meta=$(git rev-parse --absolute-git-dir) || exit 1',
    'dir="$meta/capsule-hooks"',
    'mkdir -p "$dir" || exit 1',
    'old=$(git rev-parse --path-format=absolute --git-path hooks) || exit 1',
    // PUSH-CHECK-NOT-ITSELF: a link to another push check would look for its files in this folder and so call this one again, without end
    // (12-24 07:18: one scene became 5,286 processes and 62 GB, and a spot stopped answering). The other check is called where it lives.
    '[ "$dir/previous" -ef "$dir/pre-push" ] && { rm -f "$dir/previous" || exit 1; }',
    'if ! [ "$old" -ef "$dir" ]; then',
    '  for f in "$old"/*; do',
    '    [ -f "$f" ] && [ -x "$f" ] || continue',
    '    name=$(basename "$f")',
    '    case "$name" in pre-push) name=previous ;; check.ts|settings.json|passed|feedback|events.jsonl|previous) continue ;; esac',
    `    if [ "$name" = previous ] && [ -f "$old/check.ts" ]; then rm -f "$dir/previous"; printf '#!/bin/sh\\nexec "%s/pre-push" "$@"\\n' "$old" > "$dir/previous" || exit 1; [ "$windows" ] || chmod +x "$dir/previous" || exit 1; continue; fi`,
    '    if [ "$windows" ]; then cp -f "$f" "$dir/$name"; else ln -sf "$f" "$dir/$name"; fi || exit 1',
    '  done',
    'fi',
    `printf '%s' ${quote(source)} > "$dir/check.ts" || exit 1`,
    `printf '%s' ${quote(JSON.stringify(settings))} > "$dir/settings.json" || exit 1`,
    // Git hands a hook GIT_DIR. The tests this hook runs would inherit it, and their fixture «git init» and «git config» would write
    // into the repository being pushed (12-22: two hosts lost their commit identity and every worktree read as bare).
    `printf '%s\\n' '#!/bin/sh' 'unset ${GIT_LOCATION_ENV_KEYS.join(' ')}' 'exec bun "$(dirname "$0")/check.ts" "$@"' > "$dir/pre-push" || exit 1`,
    '[ "$windows" ] || chmod +x "$dir/pre-push" || exit 1',
    ...enableWorktreeConfigShellLines(''),
    'git config --worktree core.hooksPath "$dir" || exit 1',
  ].join('\n');
}

/** Windows has no «sh» on PATH: the one of Git Bash or of the Git inside the app runs the setup, with its own tools first. The script comes
 *  over stdin there, because a Windows command line holds 32,767 characters at most. */
export function runCapsulePushSetup(script: string, cwd: string, deps: ShellAdapterDeps = {}, exec: typeof execFileSync = execFileSync): string {
  if ((deps.platform ?? process.platform) !== 'win32') return exec('sh', ['-c', script], { cwd, encoding: 'utf8' });
  const shell = scriptShell(deps);
  if (!shell.found) throw new Error('a repository capsule needs the sh of Git: install Git for Windows or start it from the Elanous app (needs-sh)');
  const env = { ...(deps.env ?? process.env) }, key = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'Path';
  env[key] = [win32.dirname(shell.path), env[key]].filter(Boolean).join(win32.delimiter);
  return exec(shell.path, ['-s'], { cwd, encoding: 'utf8', env: env as NodeJS.ProcessEnv, input: script, windowsHide: true });
}

export function installCapsulePush(cwd: string, state?: string): string | undefined {
  if (!existsSync(join(cwd, '.git'))) return;
  const dir = runCapsulePushSetup(capsulePushSetup() + '\nprintf %s "$dir"', cwd);
  if (state) writeFileSync(join(dir, 'ledger-path'), join(state, 'pre-push-tsc.jsonl'));
  return dir;
}

/** SUBAGENT-RESULT-SECURITY: the hook of a subagent's checkout judges what it pushes. The code is this process's, never the checkout's. */
export function guardSubagentResult(dir: string, base: string, policyPath?: string, mainUrl?: string): void {
  writeFileSync(join(dir, 'security-result'), JSON.stringify({ module: join(import.meta.dir, 'capsule-security-result.ts'), base, policyPath, mainUrl }));
}

/** REPAIR-KEEPS-WHAT-A-TEST-ASKS: HQ refuses a light body's repair that took something a test of the pull request asks. The push check asks the same
 *  question first, while the body can still put the line back. The code is this process's; a body that may change tests has no such file. */
export function keepPrTests(dir: string): void { writeFileSync(join(dir, 'pr-tests'), join(import.meta.dir, '../kit/fleet-conductor/lost-test.ts')); }

/** BODY-TYPES-ELSEWHERE: a subagent's checkout, and one whose unfinished work is being saved, says so here, and the push check and `ci-typecheck-changed` both read it. One compiler took 13 GB
 *  and 2.7 cores where the subagent itself took 0.5 GB and 0.03 (two hosts, 12-23), so the types of its commit are read once, on a check host. */
export function typesElsewhere(dir: string): void { writeFileSync(join(dir, 'types-elsewhere'), ''); }

export function pushFeedback(dir?: string): { message: string; retry: boolean; checkout: string } | null {
  if (!dir || !existsSync(join(dir, 'feedback'))) return null;
  return JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8'));
}

/** The push check shipped this commit with red rules checks and wrote their names beside itself: the line for the body's end. null = none for this commit. */
export function shippedRatchetsRed(dir: string | undefined, head: string): string | null {
  try {
    if (!dir) return null;
    const row = JSON.parse(readFileSync(join(dir, 'ratchets-red'), 'utf8')) as { head?: string; names?: unknown };
    const names = Array.isArray(row.names) ? row.names.filter((n): n is string => typeof n === 'string') : [];
    return row.head === head && names.length ? `${BODY_RATCHETS_LINE} red at the fleet's push: ${names.join(' · ').slice(0, 600)}` : null;   // not-policy: one line of an end
  } catch { return null; }
}

/** Did the push hook let this commit through? The hook writes the line itself, so a push with the hook switched off leaves none. */
export function pushCheckPassed(dir: string, head: string): boolean {
  const file = join(dir, 'passed');
  return existsSync(file) && readFileSync(file, 'utf8').split('\n').includes(head);
}

// A preemptible capsule hands HQ a ref instead of pushing. Measure that ref here, before advertising it.
export function checkShipHead(cwd: string, dir: string | undefined, head: string, push?: { remote: string; url: string; localRef: string; remoteRef: string; oldHead: string }): void {
  if (dir) execFileSync('bun', [join(dir, 'check.ts'), push?.remote ?? 'origin', push?.url ?? '', '--ship'], {
    cwd, input: `${push?.localRef ?? 'HEAD'} ${head} ${push?.remoteRef ?? 'refs/heads/ship'} ${push?.oldHead ?? '0'.repeat(40)}\n`, stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function resolveGitDirs(cwd: string): { gitDir?: string; commonDir?: string } {
  try {
    const [rawGitDir, rawCommonDir] = execFileSync('git', ['-C', cwd, 'rev-parse', '--git-dir', '--git-common-dir'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split(/\r?\n/);
    return {
      gitDir: rawGitDir ? resolve(cwd, rawGitDir) : undefined,
      commonDir: rawCommonDir ? resolve(cwd, rawCommonDir) : undefined,
    };
  } catch {
    return {};
  }
}

function isWithinDir(target: string, root: string): boolean {
  const realTarget = existsSync(target) ? realpathSync(target) : resolve(target);
  const realRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  return realTarget === realRoot || realTarget.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
}

/** Hook and git-config paths that a subagent capsule shell must never modify. */
export function capsuleHookDirs(cwd: string): string[] {
  const dirs = new Set<string>();
  const addProtected = (base: string) => {
    dirs.add(join(base, 'hooks'));
    dirs.add(join(base, 'capsule-hooks'));
    dirs.add(join(base, 'config'));
    dirs.add(join(base, 'config.worktree'));
  };
  addProtected(join(cwd, '.git'));
  const { gitDir, commonDir } = resolveGitDirs(cwd);
  if (gitDir) addProtected(gitDir);
  if (commonDir) addProtected(commonDir);
  return [...dirs];
}

/** External git metadata paths needed for `git add` / `git commit` inside a git worktree, excluding hooks and config. */
export function capsuleGitMetadataDirs(cwd: string): string[] {
  const { gitDir, commonDir } = resolveGitDirs(cwd);
  const dirs = new Set<string>();
  if (gitDir && !isWithinDir(gitDir, cwd)) dirs.add(gitDir);
  if (commonDir && !isWithinDir(commonDir, cwd)) {
    dirs.add(join(commonDir, 'objects'));
    dirs.add(join(commonDir, 'refs'));
    dirs.add(join(commonDir, 'logs'));
  }
  return [...dirs];
}
