import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerReleaseCommands } from '../../../cli/release-cli.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { PrinciplesRefusedError } from '../../../kit/principles-lint/live.js';
import { checklistDevVersion, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-SEED-THROUGH-CELL-DOOR',
  title: 'Roadmap row without a done criterion is refused at checklist seed',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'checklist-seed-'));
    const version = checklistDevVersion();
    const roadmap = join(root, 'roadmap.md');
    writeFileSync(roadmap, '| K1 | Missing completion criterion | 🟡 |\n');
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root, 'flag');
    try {
      const cli = new Command().exitOverride();
      registerReleaseCommands(cli);
      let refusal: unknown;
      try {
        await cli.parseAsync(['release', 'checklist', '--version', version, 'seed', '--from', roadmap], { from: 'user' });
      } catch (error) {
        refusal = error;
      }
      const { items, history } = listChecklist(version);
      const rules = refusal instanceof PrinciplesRefusedError ? refusal.findings.map(finding => finding.rule) : [];
      const observed = { rules, items: items.length, history: history.length };
      ctx.recorder.event('checklist-seed.cell-door', observed);
      return rules.includes('done-proof-required') && items.length === 0 && history.length === 0
        ? { ok: true }
        : { ok: false, reason: 'seed must refuse without writing', diff: JSON.stringify({ ...observed, refusal: String(refusal) }) };
    } finally {
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
