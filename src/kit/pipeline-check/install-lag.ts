import { runGitCommand } from '../../git-fs/runner.js';
import { currentInstallInfo } from '../../version/install-info.js';
import { fedGitDir } from '../../fed-state/kpi.js';

// All main landings count here. Rail decision timestamps and feature branch
// author dates can both differ from the first-parent merge time.
export function lagMinutes(log: string | null, nowMs: number): number | null {
  if (log === null || !Number.isFinite(nowMs)) return null;
  if (log === '') return 0;
  const lines = log.replace(/\n$/, '').split('\n');
  if (lines.some(line => !/^\d+$/.test(line))) return null;
  const times = lines.map(Number);
  const oldest = times.reduce((a, b) => Math.min(a, b));
  return Number.isFinite(oldest) ? Math.max(0, Math.floor((nowMs - oldest * 1000) / 60_000)) : null;
}

export const landingLog = (sha: string) => ['log', '--first-parent', '--format=%ct', sha + '..origin/main'];
export function installLag(nowMs: number, repo = fedGitDir(), sha = currentInstallInfo().commit): number | null {
  if (!sha || !/^[a-f0-9]{7,40}$/i.test(sha)) return null;
  try {
    const result = runGitCommand(repo, landingLog(sha), { timeout: 5000 });
    return lagMinutes(result.status === 0 && !result.errorCode ? result.stdout : null, nowMs);
  } catch { return null; }
}
