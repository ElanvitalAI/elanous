import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { runStewardStage } from '../../../steward/triage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45379-PROOF',
  title: 'Triage uses the liaison organization for owned work and rejects unknown owners',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'steward-org');
    mkdirSync(join(root, 'steward'), { recursive: true });
    writeFileSync(join(root, 'config.json'), JSON.stringify({ loops: { steward: { tracks: {
      UX: 'Stale configured UX area', LEGACY: 'Configured legacy track',
    } } } }));
    setElanousConfigDir(root, 'flag');
    try {
      const owners = ['UX', 'COS', 'JUDGE-BUTLER', 'OP', 'LEGACY', 'NOT-A-SEAT'];
      const issues = owners.map((owner, i) => ({ identifier: `TEST-${i}`, ref: `test-${i}`, title: `Work for ${owner}`, body: '' }));
      writeFileSync(join(root, 'steward', 'issues.json'), JSON.stringify(issues));
      let uxArea: string | undefined;
      await runStewardStage('triage', { root, getSecret: async () => 'synthetic', decide: () => true, judge: async (issue, _issues, tracks) => {
        uxArea = tracks?.UX;
        return { rung: 1, dependsOn: [], priority: 1, why: 'synthetic', owner: owners[Number(issue.identifier.split('-')[1])] };
      } });
      const rows = JSON.parse(readFileSync(join(root, 'steward', 'triage.json'), 'utf8')) as Array<{ issue: string; owner?: string }>;
      const actual = issues.map(issue => rows.find(row => row.issue === issue.identifier)?.owner ?? null);
      ctx.recorder.event('steward-org-owners', { actual });
      if (!uxArea?.startsWith('표면 계약')) return { ok: false, reason: 'liaison-precedence', diff: uxArea ?? 'missing UX area' };
      if (JSON.stringify(actual) !== JSON.stringify(['UX', 'COS', 'JUDGE-BUTLER', 'OP', 'LEGACY', null])) return { ok: false, reason: 'owner-routing', diff: JSON.stringify(actual) };
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
