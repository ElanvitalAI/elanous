// Worker publication door: a retained HEAD is never force-pushed over another attempt.
import { spawnSync } from 'node:child_process';

function git(args: string[]) {
  return spawnSync('git', args, { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 });
}

/**
 * Publish HEAD to `branch`, or to `<branch>-<head>[-<n>]` when the remote branch has divergent work.
 * Never force-pushes or overwrites an existing remote branch with a different commit.
 */
export function publishWorkerHead(branch: string): { ok: true; branch: string } | { ok: false; detail: string } {
  if (!branch || branch.startsWith('-') || git(['check-ref-format', '--branch', branch]).status !== 0)
    return { ok: false, detail: 'invalid branch name' };
  const headResult = git(['rev-parse', '--verify', 'HEAD^{commit}']);
  const head = headResult.stdout?.trim() ?? '';
  if (headResult.status !== 0 || !/^[a-f0-9]{40,64}$/.test(head)) return { ok: false, detail: 'cannot resolve HEAD commit' };
  const rejected = (message: string) => /\[rejected\][^\n]*\((?:non-fast-forward|fetch first)\)/i.test(message);
  const pushTo = (target: string) => git(['push', 'origin', `${head}:refs/heads/${target}`]);
  const first = pushTo(branch);
  if (first.status === 0) return { ok: true, branch };
  const firstMessage = `${first.stdout ?? ''}\n${first.stderr ?? ''}`;
  if (first.error || !rejected(firstMessage)) return { ok: false, detail: `push failed: ${first.error?.message ?? firstMessage.trim()}` };
  for (let attempt = 0; attempt < 32; attempt++) {
    const target = `${branch}-${head}${attempt ? `-${attempt}` : ''}`;
    const ref = `refs/heads/${target}`;
    const lookup = git(['ls-remote', '--heads', 'origin', ref]);
    if (lookup.status !== 0 || lookup.error) return { ok: false, detail: `recovery branch read failed: ${lookup.error?.message ?? lookup.stderr}` };
    const text = lookup.stdout ?? '';
    if (text) {
      const match = /^([a-f0-9]{40,64})\t([^\n]+)\n$/.exec(text);
      if (!match || match[2] !== ref) return { ok: false, detail: 'recovery branch read was malformed' };
      if (match[1] === head) return { ok: true, branch: target };
      continue;
    }
    const push = pushTo(target);
    if (push.status === 0) return { ok: true, branch: target };
    const message = `${push.stdout ?? ''}\n${push.stderr ?? ''}`;
    if (push.error || !rejected(message)) return { ok: false, detail: `push failed: ${push.error?.message ?? message.trim()}` };
    // A competing publisher may have installed this exact commit. Re-read before choosing another name.
    const raced = git(['ls-remote', '--heads', 'origin', ref]);
    if (raced.status !== 0 || raced.error) return { ok: false, detail: 'recovery branch re-read failed' };
    if (raced.stdout === `${head}\t${ref}\n`) return { ok: true, branch: target };
    if (!/^[a-f0-9]{40,64}\t[^\n]+\n$/.test(raced.stdout ?? '') || !raced.stdout.endsWith(`\t${ref}\n`))
      return { ok: false, detail: 'recovery branch re-read was malformed' };
  }
  return { ok: false, detail: 'push failed: recovery branch collisions exceeded limit' };
}

if (import.meta.main) {
  const result = publishWorkerHead(process.argv[2] ?? '');
  if (result.ok) console.log(result.branch);
  else { console.error(result.detail); process.exitCode = 1; }
}
