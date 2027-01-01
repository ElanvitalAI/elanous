// A request may be consumed only on positive, fresh evidence. Every read failure leaves it for the normal rail.
import { join } from 'node:path';
import { ledgerEnd } from '../kit/stage-ledger/rail-install-checks.js';
import { projectRail } from '../kit/stage-ledger/rail.js';
import type { StageRow } from '../kit/stage-ledger/index.js';
import { installLag } from '../kit/pipeline-check/install-lag.js';
import { currentInstallInfo } from '../version/install-info.js';
import { fedGitDir } from '../fed-state/main-landings.js';
import { runGitCommand } from '../git-fs/runner.js';

export function answeredRailRequest(root: string, request: { id?: string; at?: string; fields: Record<string, unknown> }, now: Date, measureLag = installLag): { install: string; why: string } | null {
  try {
    const asked = Date.parse(request.at ?? '');
    if (!request.id || !Number.isFinite(asked) || asked > +now || request.fields.hosts && request.fields.hosts !== 'all') return null;
    const rows = ledgerEnd(join(root, 'stage-ledger', 'rail.jsonl'), asked);
    if (!rows || rows.some(r => !r || typeof r !== 'object' || r.stage !== 'rail' || typeof r.id !== 'string' || !['request', 'exec', 'result', 'event'].includes(String(r.phase)) || !Number.isFinite(Date.parse(String(r.at))))) return null;
    const rail = projectRail(rows as unknown as StageRow[]).entries.filter(e => e.kind === 'rail' && e.endedAt && Number.isFinite(Date.parse(e.endedAt)) && Date.parse(e.endedAt) <= +now)
      .sort((a, b) => Date.parse(b.endedAt!) - Date.parse(a.endedAt!))[0];
    if (!rail || Date.parse(rail.endedAt!) <= asked || rail.outcome !== 'ok' || rail.rc !== 0 || rail.namedHosts || rail.failedHosts?.length || rail.isolatedHosts?.length) return null;
    // Require both halves of the stage ledger, rather than projecting a lone result into a complete install.
    if (!rows.some(r => r.id === rail.id && r.phase === 'request') || !rows.some(r => r.id === rail.id && r.phase === 'result' && r.outcome === 'done')) return null;
    const installed = /(?:^|[^0-9a-f])([0-9a-f]{7,40})$/i.exec(rail.target ?? '')?.[1];
    if (!installed) return null;
    const why = typeof request.fields.why === 'string' ? request.fields.why.trim() : '';
    const explicit = [request.fields.urgent_sha, request.fields.expected_sha].filter(x => x !== undefined && x !== null && x !== '');
    if (explicit.some(x => typeof x !== 'string' || !/^[0-9a-f]{7,40}$/i.test(x))) return null;
    const commits = [...new Set([...explicit as string[], ...(why.match(/\b(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi) ?? [])])];
    if (commits.length) {
      for (const commit of commits) {
        const check = runGitCommand(fedGitDir(), ['merge-base', '--is-ancestor', commit, installed], { timeout: 5000 });
        if (check.status !== 0 || check.errorCode) return null;
      }
      return { install: rail.id, why: `installed ${installed} contains ${commits.join(', ')}` };
    }
    if (['OP', 'DIRECTOR', 'CROWN'].includes(String(request.fields.actor).toUpperCase())) return null;
    const lag = /^ops_install_lag_min over (\d+(?:\.\d+)?)$/u.exec(why);
    if (!lag) return null;
    // If this host has since moved behind the ledger's target, a small lag here is not evidence about that fleet install.
    if (measureLag === installLag) {
      const current = currentInstallInfo().commit;
      if (!current) return null;
      const check = runGitCommand(fedGitDir(), ['merge-base', '--is-ancestor', installed, current], { timeout: 5000 });
      if (check.status !== 0 || check.errorCode) return null;
    }
    const measured = measureLag(+now);
    if (measured === null || !Number.isFinite(measured) || measured < 0 || measured > Number(lag[1])) return null;
    return { install: rail.id, why: `ops_install_lag_min ${measured} <= ${lag[1]}` };
  } catch { return null; }
}
