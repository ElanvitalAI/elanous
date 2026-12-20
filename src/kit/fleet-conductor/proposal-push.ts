import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type GitResult = { status: number | null; stdout: string; stderr?: string };

/** Ordinary push rejects divergence but could still advance a newly pushed
 * intermediate ancestor or recreate a deleted branch. Check Git's advertised
 * old OID in pre-push. Keep the repository hook and its original stdin. */
export function pushProposal(git: (args: string[], env?: NodeJS.ProcessEnv) => GitResult,
  args: string[], expected: string): GitResult {
  const original = git(['rev-parse', '--path-format=absolute', '--git-path', 'hooks/pre-push']);
  const hook = original.stdout.trim();
  if (original.status !== 0 || !hook) throw new Error('Cannot resolve pre-push hook');
  const dir = mkdtempSync(join(tmpdir(), 'proposal-push-'));
  try {
    writeFileSync(join(dir, 'pre-push'), `#!/bin/sh
IFS= read -r line || exit 1
[ "\${line##* }" = "$EXPECTED_PARENT" ] || exit 1
if [ -x "$ORIGINAL_HOOK" ]; then
  printf '%s\\n' "$line" | "$ORIGINAL_HOOK" "$@"
fi
`, { mode: 0o700 });
    return git(['-c', 'core.hooksPath=' + dir, ...args], { ...process.env, ORIGINAL_HOOK: hook, EXPECTED_PARENT: expected });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
