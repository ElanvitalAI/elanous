import type { GitRun } from '../../git-fs/smart-run.js';
import { exportListPolicies, guardExportList } from './export-list-guard.js';

/** Return a refusal card, or null when each declared export list is preserved. */
export function exportListRefusal(git: GitRun, base: string, pr: string, main: string, result: string): string | null {
  const policies = exportListPolicies();
  const issues: string[] = [];
  if (!policies.length) issues.push('Export-list policy unavailable');
  for (const policy of policies) {
    const read = (ref: string): string | null => {
      const tree = git(['ls-tree', '--full-tree', ref, '--', policy.path]);
      if (tree.status !== 0) return null;
      if (!tree.stdout.trim()) return '{}';
      const blob = git(['show', `${ref}:${policy.path}`]);
      return blob.status === 0 ? blob.stdout : null;
    };
    const texts = [base, pr, main, result].map(read);
    if (texts.some(t => t === null)) { issues.push('Unable to read export list'); continue; }
    const check = guardExportList(texts[0]!, texts[1]!, texts[2]!, texts[3]!, policy);
    if (!check.ok) issues.push(...check.missing);
  }
  return issues.length ? ['The lines that block publication would shrink. DIRECTOR reads it.', ...issues.slice(0, 12).map(x => `  - ${x}`)].join('\n') : null;
}
