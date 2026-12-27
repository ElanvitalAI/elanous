import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRevision } from './code-revision.js';

const startedAtMs = Date.now() - process.uptime() * 1000;
const loadedAtMs = Date.now();
function observedSha(): string | null {
  try {
    const revision = codeRevision();
    return typeof revision === 'string' && /^[0-9a-f]{7,40}$/i.test(revision) ? revision : null;
  } catch { return null; }
}
const loadedSha = observedSha();
const packageRoot = fileURLToPath(new URL('../../', import.meta.url));

/** Read the active version, not the version directory from which this process was launched. */
export function installedRevision(root: string): string | null {
  const versionDir = dirname(dirname(root));
  const versionsDir = dirname(versionDir);
  if (basename(root) !== 'elanous' || basename(dirname(root)) !== 'node_modules' || basename(versionsDir) !== 'versions') return observedSha();
  try {
    const current = realpathSync(join(dirname(versionsDir), 'current'));
    if (dirname(current) !== realpathSync(versionsDir)) return null;
    for (const path of [join(current, 'install.json'), join(current, 'node_modules', 'elanous', 'src', 'version', 'packed-revision.json')]) {
      try {
        const data: unknown = JSON.parse(readFileSync(path, 'utf8'));
        const commit = data && typeof data === 'object' ? (data as { commit?: unknown }).commit : null;
        if (typeof commit === 'string' && /^[0-9a-f]{7,40}$/iu.test(commit)) return commit;
      } catch { /* Try the package stamp. */ }
    }
  } catch { /* The current version cannot be verified. */ }
  return null;
}

/** Observed process-start revision; late module loading after a deployment cannot prove the running revision. */
export function liveBuildFacts(): { runningSha: string | null; startedAtMs: number; deployedSha: string | null; deployedAtMs: number | null } {
  const deployedSha = installedRevision(packageRoot);
  let deployedAtMs: number | null = null;
  try {
    const versionDir = dirname(dirname(packageRoot));
    const versionsDir = dirname(versionDir);
    const versioned = basename(packageRoot) === 'elanous' && basename(dirname(packageRoot)) === 'node_modules' && basename(versionsDir) === 'versions';
    deployedAtMs = statSync(versioned ? join(dirname(versionsDir), 'current', 'install.json') : join(packageRoot, 'package.json')).mtimeMs;
  } catch { /* Keep unknown. */ }
  const runningSha = deployedAtMs !== null && loadedAtMs > deployedAtMs && startedAtMs < deployedAtMs ? null : loadedSha;
  return { runningSha, startedAtMs, deployedSha, deployedAtMs };
}
