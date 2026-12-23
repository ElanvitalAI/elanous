import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGitCommand } from '../git-fs/runner.js';

export const HQ_PUSH_CHECK_COMMAND = 'bun run scripts/ci-typecheck-changed.ts --remote';
const HOOK_MARKER = '# elanous-hq-pre-push-v1';
const SHA40 = /^[0-9a-f]{40}$/i;
const ZERO_OID = '0000000000000000000000000000000000000000';

/** POSIX pre-push hook for the shared HQ bare repository.
 *  Checks the shared git common dir directly without enabling extensions.worktreeConfig. */
export function hqPrePushHookScript(): string {
  return [
    '#!/bin/sh',
    HOOK_MARKER,
    'common_dir=$(git rev-parse --path-format=absolute --git-common-dir) || exit 1',
    'origin_url=$(git remote get-url --push origin 2>/dev/null || :)',
    'while IFS=\' \' read -r local_ref local_sha remote_ref remote_sha; do',
    '  [ -n "$local_sha" ] || continue',
    `  case "$local_sha" in ${ZERO_OID}) continue ;; esac`,
    '  if [ -n "${ELANOUS_HQ_GATE_TARGET:-}" ] && [ "$2" = "$ELANOUS_HQ_GATE_TARGET" ] && [ "$1" != origin ] && [ "$2" != "$origin_url" ] && [ "$remote_ref" = "refs/elanous/gate/$local_sha" ]; then continue; fi',
    '  local_sha=$(printf \'%s\' "$local_sha" | tr \'A-F\' \'a-f\')',
    '  check_file="$common_dir/hq-push-checks/$local_sha"',
    '  if [ ! -f "$check_file" ] || ! grep -Fq "\\"commit\\":\\"$local_sha\\"" "$check_file" || ! grep -Fq \'"status":"green"\' "$check_file"; then',
    '    short=$(printf \'%s\' "$local_sha" | cut -c1-12)',
    '    echo "HQ push refused: commit $short ($local_ref) has no green remote check." >&2',
    `    echo "Run: ${HQ_PUSH_CHECK_COMMAND}" >&2`,
    '    exit 1',
    '  fi',
    'done',
    '',
  ].join('\n');
}

/** Install or update the HQ pre-push hook in `<repo>/hooks/pre-push` without touching worktreeConfig. */
export function ensureHqPrePushHook(repo: string): void {
  const hooksDir = join(repo, 'hooks');
  const hookPath = join(hooksDir, 'pre-push');
  const desired = hqPrePushHookScript();
  if (existsSync(hookPath)) {
    const current = readFileSync(hookPath, 'utf8');
    if (current === desired) { chmodSync(hookPath, 0o755); return; }
    if (!current.includes('# elanous-hq-pre-push-')) throw new Error(`cannot install HQ pre-push check: unmanaged hook at ${hookPath}`);
  }
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(hookPath, desired, { mode: 0o755 });
  chmodSync(hookPath, 0o755);
}

/** Record a green remote check for `commit` under the repository's shared git common dir. */
export function recordHqRemoteCheckPass(repo: string, commit: string, tool: string, host: string): void {
  const normalized = commit.trim().toLowerCase();
  if (!SHA40.test(normalized) || !existsSync(repo)) return;
  const common = runGitCommand(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  if (common.status !== 0) return;
  const commonDir = common.stdout.trim();
  if (!commonDir) return;
  const dir = join(commonDir, 'hq-push-checks');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, normalized);
  const tmp = join(dir, `.${normalized}.${process.pid}.${randomUUID()}.tmp`);
  const payload = JSON.stringify({
    schema: 1,
    status: 'green',
    commit: normalized,
    tool,
    host,
    at: new Date().toISOString(),
  }) + '\n';
  writeFileSync(tmp, payload, { mode: 0o600, flag: 'wx' });
  try { renameSync(tmp, target); }
  catch (error) { rmSync(tmp, { force: true }); throw error; }
}
