// HAND-PR-CHANGED-TSC-RED. The same installer runs in the remote launch shell and the local fleet driver.
// Keep state outside the checkout so add -A cannot ship it. Nested harness worktrees share the capsule's guard.
import { opsNumber } from '../kit/ops-values/reader.js';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../git-fs/location-env.js';
import { enableWorktreeConfigShellLines } from '../git-fs/worktree-config-shell.js';
import { parse } from 'yaml';
import { loadRepairTargetPolicy } from './capsule-repair-target.js';
import { loadRemoteUniversePolicy } from './remote-universe.js';
import { workerFleetPolicyPath } from './fleet-policy.js';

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
  const { repoUrl, fetchTimeoutS } = loadRemoteUniversePolicy();
  const settings = {
    fileCap: opsNumber('fleet-conductor.yaml#foreign_pr.file_cap'),
    extraFiles: opsNumber('fleet-conductor.yaml#foreign_pr.extra_files'),
    repairRemote: loadRepairTargetPolicy(path).remote, repoUrl, fetchTimeoutS,
    ratchetGuides, errors: limit(policy.pre_push_tsc.errors), repairs: limit(policy.continue.max_continues),
  };
  const source = readFileSync(join(import.meta.dir, 'pre-push-hook.ts'), 'utf8');
  return [
    'meta=$(git rev-parse --absolute-git-dir) || exit 1',
    'dir="$meta/capsule-hooks"',
    'mkdir -p "$dir" || exit 1',
    'old=$(git rev-parse --path-format=absolute --git-path hooks) || exit 1',
    'if [ "$old" != "$dir" ]; then',
    '  for f in "$old"/*; do',
    '    [ -f "$f" ] && [ -x "$f" ] || continue',
    '    name=$(basename "$f")',
    '    case "$name" in pre-push) name=previous ;; check.ts|settings.json|passed|feedback|events.jsonl|previous) continue ;; esac',
    '    ln -sf "$f" "$dir/$name" || exit 1',
    '  done',
    'fi',
    `printf '%s' ${quote(source)} > "$dir/check.ts" || exit 1`,
    `printf '%s' ${quote(JSON.stringify(settings))} > "$dir/settings.json" || exit 1`,
    // Git hands a hook GIT_DIR. The tests this hook runs would inherit it, and their fixture «git init» and «git config» would write
    // into the repository being pushed (12-22: two hosts lost their commit identity and every worktree read as bare).
    `printf '%s\\n' '#!/bin/sh' 'unset ${GIT_LOCATION_ENV_KEYS.join(' ')}' 'exec bun "$(dirname "$0")/check.ts" "$@"' > "$dir/pre-push" || exit 1`,
    'chmod +x "$dir/pre-push" || exit 1',
    ...enableWorktreeConfigShellLines(''),
    'git config --worktree core.hooksPath "$dir" || exit 1',
  ].join('\n');
}

export function installCapsulePush(cwd: string, state?: string): string | undefined {
  if (!existsSync(join(cwd, '.git'))) return;
  const dir = execFileSync('sh', ['-c', capsulePushSetup() + '\nprintf %s "$dir"'], { cwd, encoding: 'utf8' });
  if (state) writeFileSync(join(dir, 'ledger-path'), join(state, 'pre-push-tsc.jsonl'));
  return dir;
}

/** SUBAGENT-RESULT-SECURITY: the hook of a subagent's checkout judges what it pushes. The code is this process's, never the checkout's. */
export function guardSubagentResult(dir: string, base: string, policyPath?: string, mainUrl?: string): void {
  writeFileSync(join(dir, 'security-result'), JSON.stringify({ module: join(import.meta.dir, 'capsule-security-result.ts'), base, policyPath, mainUrl }));
}

export function pushFeedback(dir?: string): { message: string; retry: boolean; checkout: string } | null {
  if (!dir || !existsSync(join(dir, 'feedback'))) return null;
  return JSON.parse(readFileSync(join(dir, 'feedback'), 'utf8'));
}

/** Did the push hook let this commit through? The hook writes the line itself, so a push with the hook switched off leaves none. */
export function pushCheckPassed(dir: string, head: string): boolean {
  const file = join(dir, 'passed');
  return existsSync(file) && readFileSync(file, 'utf8').split('\n').includes(head);
}

// A preemptible capsule hands HQ a ref instead of pushing. Measure that ref here, before advertising it.
export function checkShipHead(cwd: string, dir: string | undefined, head: string): void {
  if (dir) execFileSync('bun', [join(dir, 'check.ts'), '--ship'], {
    cwd, input: `HEAD ${head} refs/heads/ship -\n`, stdio: ['pipe', 'pipe', 'pipe'],
  });
}
