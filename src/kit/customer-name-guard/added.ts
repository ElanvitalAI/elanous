import { noLazyFetchEnv } from '../../git-fs/no-lazy-fetch.js';

/**
 * CUSTOMER-NAME-SCRUB read · LAND-DECIDE-HOLD-CHANGED-COST (12-09 22:1x KST 실측): the read fetched `pull/<N>/head` before every scan,
 * even when local-git-latest had already brought the head in (refs/remotes/origin/pr/*). On the HQ repo that fetch spends minutes in
 * its connectivity walk (`git fetch -q origin pull/44678/head` = 4 min 03 s for a head already present) → the 60 s timeout → the read
 * returned null → nothing was cached → every re-measure of that PR (hold-changed · receipt-changed · …) paid the 60 s again. 293 of
 * 724 open heads had no scan on disk. A head already in the object store is diffed directly (8–9 s once, then the disk cache);
 * only a missing head is fetched.
 */
export function nameGuardAdded(run: (args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv) => { status: number | null; stdout?: string | null }, car: { number: number; head: string }): { added: string[] } | null {
  const present = run(['cat-file', '-e', `${car.head}^{commit}`], 15_000, noLazyFetchEnv()).status === 0;
  if (!present && run(['fetch', '-q', 'origin', `pull/${car.number}/head`], 60_000).status !== 0) return null;
  const diff = run(['diff', '--no-color', '--unified=0', `origin/main...${car.head}`], 60_000);
  return diff.status === 0 ? { added: (diff.stdout ?? '').split('\n') } : null;
}
