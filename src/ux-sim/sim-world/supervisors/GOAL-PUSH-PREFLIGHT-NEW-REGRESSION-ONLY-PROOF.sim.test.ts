import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runPushRatchetPreflight } from '../../../git-fs/ratchet-preflight.js';
import { incidentStats, loadIncidentPolicy, type IncidentNotice } from '../../../kit/incident/index.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { activeBoardVersion } from '../../../ops-dashboard/current-version.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { createTempGitRepo } from '../../temp-git-repo.js';

test('PUSH-PREFLIGHT-NEW-REGRESSION-ONLY: main red, unrelated push, regressions and stale cache', () => {
  const file = 'src/ux-sim/sim-world/synthetic.ts';
  const red = `export default '${catalogModelId('tier.budget')}';\n`;
  const f = createTempGitRepo({ branch: 'OP/unrelated', files: { [file]: red },
    commits: [{ message: 'unrelated', files: { 'src/other.ts': 'export {};\n' } }] });
  const previous = getElanousConfigDirOverride();
  const stateRoot = mkdtempSync(join(process.cwd(), '.push-sim-'));
  try {
    setElanousConfigDir(stateRoot);
    const notices: IncidentNotice[] = [];
    const incidents = { stateRoot, policy: loadIncidentPolicy().policy!, notify(n: IncidentNotice) { notices.push(n); } };
    const push = () => runPushRatchetPreflight(f.repo, { incidents });
    const git = (...args: string[]) => f.git(f.repo, args).trim();
    const main = (ref: string) => git('update-ref', 'refs/remotes/origin/main', git('rev-parse', ref));
    main('HEAD^');
    const first = push();
    expect(first.ok).toBe(true);
    expect(first.warning).toContain('llm-catalog-literals ' + file);
    expect(first.warning).not.toMatch(/failed|\n/);
    const base = git('rev-parse', 'HEAD^');
    const cache = join(f.repo, '.git/push-ratchets-v1', base + '.json');
    const cached = statSync(cache).ino;
    expect(push().ok).toBe(true);
    expect(statSync(cache).ino).toBe(cached);
    const rows = listChecklist(activeBoardVersion()).items.filter(i => i.id.startsWith('MAIN-RED-'));
    expect(rows).toHaveLength(1);
    expect(notices).toContainEqual(expect.objectContaining({ key: rows[0]!.id, to: rows[0]!.owner }));
    expect(incidentStats(incidents, new Date()).open).toBe(1);

    writeFileSync(join(f.repo, 'src/other.ts'), `const expires_at = '${new Date(Date.UTC(2026, 0, 1)).toISOString()}';\n`);
    const added = push();
    expect(added.ok).toBe(false);
    expect(added.violations).toEqual(['[resource] src/other.ts: expiry 1 > 0']);
    writeFileSync(join(f.repo, 'src/other.ts'), red);
    expect(push().violations.some(v => v.includes('src/other.ts'))).toBe(true);
    writeFileSync(join(f.repo, 'src/other.ts'), '');
    writeFileSync(join(f.repo, file), red.repeat(2));
    expect(push().ok).toBe(false);
    writeFileSync(join(f.repo, file), red);
    writeFileSync(cache, JSON.stringify({ base: 'stale', failures: [] }));
    expect(push().ok).toBe(true);
    main('HEAD^^');
    expect(push().ok).toBe(false);
    writeFileSync(join(f.repo, file), '');
    expect(push()).toMatchObject({ ok: true, warning: undefined });
  } finally {
    if (previous) setElanousConfigDir(previous); else resetElanousConfigDir();
    f.cleanup();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
