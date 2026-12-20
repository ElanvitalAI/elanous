import { randomUUID } from 'node:crypto';

// Carry the source independently of placement. Never turn a goal-supplied host into an arbitrary SSH destination.
export interface RepairRecovery {
  host: string;
  branch: string;
  commit: string;
  head: string;
  roomWaited: boolean;
}

export function parseRepairRecovery(value: unknown): RepairRecovery {
  const r = value as Partial<RepairRecovery> | null;
  if (!r || typeof r.host !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(r.host)
    || typeof r.branch !== 'string' || !/^[a-z0-9_][a-z0-9._/-]*$/i.test(r.branch) || r.branch.includes('..')
    || typeof r.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(r.commit)
    || typeof r.head !== 'string' || !/^[0-9a-f]{40}$/.test(r.head)) throw new Error('Invalid stranded repair source');
  return { host: r.host, branch: r.branch, commit: r.commit, head: r.head, roomWaited: r.roomWaited === true };
}

export async function recoverRepair(r: RepairRecovery, head: string, git: (args: string[]) => string,
  source?: (host: string) => string): Promise<string> {
  if (r.head !== head) throw new Error('Stranded repair: PR head moved');
  const ref = /^[a-f0-9]{40}$/.test(r.branch) && r.branch.startsWith(r.commit) ? r.branch : 'refs/heads/' + r.branch;
  let tip = '';
  try { tip = git(['rev-parse', '--verify', ref + '^{commit}']).trim(); } catch { /* another host */ }
  if (!tip.startsWith(r.commit)) {
    if (!source) {
      const { hostsByTag } = await import('../kit/resource-facts/index.js');
      const { loadRemoteUniversePolicy } = await import('./remote-universe.js');
      if (!hostsByTag('role:hand').includes(r.host)) throw new Error('Unknown stranded repair host');
      const policy = loadRemoteUniversePolicy();
      source = host => host + ':' + policy.repoDir.replace(/^~\//, '');
    }
    // Bind the short SHA to this fetch, even with concurrent capsules sharing the object store.
    const fetched = 'refs/repair-fetch/' + randomUUID();
    git(['fetch', '--no-tags', '--no-write-fetch-head', source(r.host), ref + ':' + fetched]);
    try {
      const branchHead = git(['rev-parse', '--verify', fetched]).trim();
      tip = git(['rev-parse', '--verify', r.commit + '^{commit}']).trim();
      git(['merge-base', '--is-ancestor', tip, branchHead]);
    } finally { git(['update-ref', '-d', fetched]); }
  }
  if (!/^[0-9a-f]{40}$/.test(tip) || !tip.startsWith(r.commit) || tip === head) throw new Error('Stranded repair SHA mismatch');
  git(['merge-base', '--is-ancestor', head, tip]);
  return tip;
}
