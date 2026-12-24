// TC-MAIL-484643: exercise the existing OP checklist decision door in an isolated ledger.
import { Command } from 'commander';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { registerReleaseChecklistSetCommand } from '../../../cli/release-checklist-set-cli.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-484643',
  title: 'OP release waiver excludes critical items',
  async run(ctx) {
    const previous = process.env.ELANOUS_TRACK;
    const version = '0.4.24';
    const ids = ['TC-MAIL-472735', 'TC-MAIL-472736', 'TC-MAIL-472737', 'TC-MAIL-472738', 'TC-MAIL-472739'];
    const evidence = 'release-waiver:0.4.24:TC-MAIL-472735,TC-MAIL-472736,TC-MAIL-472737,TC-MAIL-472738,TC-MAIL-472739';
    setElanousConfigDir(ctx.universeRoot);
    process.env.ELANOUS_TRACK = 'OP';
    try {
      for (const id of ids) addItem(version, { id, title: id, owner: 'OP', priority: 'P1' });
      for (let i = 0; i < 108; i++) addItem(version, { id: `CRITICAL-${i}`, title: `Critical ${i}`, owner: 'OP', priority: 'P0' });
      const cli = new Command().exitOverride();
      registerReleaseChecklistSetCommand(cli);
      await cli.parseAsync(['release', 'checklist', 'set', ...ids, '--version', version, '--disposition', 'known-issue', '--evidence', evidence], { from: 'user' });
      const board = listChecklist(version);
      const waived = board.items.filter(item => item.disposition === 'known-issue');
      if (waived.length !== 5 || ids.some(id => !waived.some(item => item.id === id && item.status === 'yellow' && item.priority === 'P1' && item.evidence === evidence)))
        return { ok: false, reason: 'five specified noncritical items must be waived', diff: JSON.stringify(waived) };
      const critical = board.items.filter(item => item.priority === 'P0');
      if (critical.length !== 108 || critical.some(item => item.disposition === 'known-issue'))
        return { ok: false, reason: '108 critical items must be excluded', diff: JSON.stringify(critical) };
      if (ids.some(id => !board.history.some(h => h.id === id && h.field === 'disposition' && h.by === 'OP' && h.to === 'known-issue')))
        return { ok: false, reason: 'each decision must be attributed to OP', diff: JSON.stringify(board.history) };
      ctx.recorder.event('waiver.checked', { waived: 5, criticalExcluded: 108 });
      return { ok: true };
    } finally {
      resetElanousConfigDir();
      if (previous === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = previous;
    }
  },
}];
