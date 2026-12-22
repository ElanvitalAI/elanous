import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { resolveGateRemoteSettings } from '../../self-implement/gate-remote.js';
import { getUserConfig } from '../../user-config/reader.js';
import { ownChangeLines, receiptDeltaFacts, SHA40 } from '../smart-merge/delta.js';

function gatePath() {
  const path = resolveGateRemoteSettings(getUserConfig().gateRemote).mirror;
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

// Lazy so a fully cached tick needs no fetch. A coordinator without a bare
// gate mirror keeps the same pull namespace in its local repository.
export function judgeMirror(repo: string, prs: number[], path = gatePath()) {
  const git = gitAt(existsSync(path) ? path : repo);
  const main = 'refs/remotes/origin/main';
  let heads: Map<number, string> | undefined;
  function prepare() {
    if (heads) return heads;
    heads = new Map();
    const remote = gitAt(repo)(['remote', 'get-url', 'origin']).stdout.trim();
    const refs = [...new Set(prs)].filter(n => Number.isSafeInteger(n) && n > 0)
      .map(n => `+refs/pull/${n}/head:refs/pull/${n}/head`);
    if (remote && refs.length) git(['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--', remote,
      '+refs/heads/main:' + main, ...refs]);
    const result = git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/pull']);
    for (const [, n, sha] of result.stdout.matchAll(/^refs\/pull\/(\d+)\/head ([a-f0-9]{40})$/gm)) heads.set(Number(n), sha!);
    return heads;
  }
  return {
    /** GitHub's pull ref after this batch's fetch · null = absent. */
    head: (pr: number) => prepare().get(pr) ?? null,
    paths(base: string, head: string) {
      if (!SHA40.test(base) || !SHA40.test(head)) return null;
      prepare();
      const r = git(['diff', '--name-only', '-z', base + '...' + head]);
      return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
    },
    ownChange(pr: number, head: string) {
      if (prepare().get(pr) !== head) return null;
      // One git call: `main...head` is the diff from their merge base (prDelta spends six on a patch-id nobody reads here).
      const d = git(['diff', '--no-ext-diff', '--no-color', '--binary', `${main}...${head}`]);
      return d.status === 0 ? ownChangeLines(d.stdout) : null;
    },
    delta(pr: number, old: string, head: string) {
      return prepare().get(pr) === head ? receiptDeltaFacts(git, old, head, main) : null;
    },
  };
}
