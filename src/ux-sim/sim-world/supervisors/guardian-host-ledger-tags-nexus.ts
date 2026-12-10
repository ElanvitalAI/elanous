// GUARDIAN-HOST-LEDGER-TAGS-NEXUS-1 — host add/tag/untag/rm writes a ledger row with tags and one audit line per mutation.
// Drives the real host-ledger module inside ctx.universeRoot, asserts literal step-by-step tags and 4 audit lines,
// and flips red/failed when observed state diverges from literal expectations.
import { join } from 'node:path';
import {
  appendHostMutation,
  hostLedgerPath,
  listHostAuditLines,
  listHostRows,
  readHostLedgerState,
} from '../../../resource-ledger/host-ledger.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GUARDIAN-HOST-LEDGER-TAGS-NEXUS',
    title: 'host add/tag/untag/rm writes a ledger row with tags and one audit line per mutation',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, `state-s${ctx.seed}`);
      const ledgerFile = hostLedgerPath(stateRoot);
      const host = `sim-host-${ctx.seed}`;
      const baseTs = Date.UTC(2026, 11, 9, 1, 0, 0) + ctx.seed * 60_000;
      const iso = (offsetMin: number) => new Date(baseTs + offsetMin * 60_000).toISOString();

      const t1 = iso(0);
      const t2 = iso(1);
      const t3 = iso(2);
      const t4 = iso(3);

      const s1 = appendHostMutation(ledgerFile, {
        op: 'add',
        host,
        kind: 'vm',
        tags: ['role:test', 'cloud:aws'],
        by: 'GUARDIAN',
        reason: 'sim-add',
        at: t1,
      });
      const s2 = appendHostMutation(ledgerFile, {
        op: 'tag',
        host,
        tags: ['billing:spot'],
        by: 'GUARDIAN',
        reason: 'sim-tag',
        at: t2,
      });
      const s3 = appendHostMutation(ledgerFile, {
        op: 'untag',
        host,
        tags: ['role:test'],
        by: 'GUARDIAN',
        reason: 'sim-untag',
        at: t3,
      });
      const activeByTag = listHostRows(s3.state, { tag: 'billing:spot' }).map((row) => ({
        host: row.host,
        state: row.state,
        tags: row.tags,
      }));
      const s4 = appendHostMutation(ledgerFile, {
        op: 'rm',
        host,
        by: 'GUARDIAN',
        reason: 'sim-rm',
        at: t4,
      });

      const reloaded = readHostLedgerState(ledgerFile);
      const activeAfterRm = listHostRows(reloaded, { tag: 'billing:spot' });
      const auditLines = listHostAuditLines(reloaded);

      const obs = {
        stepTags: [s1.row.tags, s2.row.tags, s3.row.tags, s4.row.tags],
        stepStates: [s1.row.state, s2.row.state, s3.row.state, s4.row.state],
        activeByTag,
        activeAfterRmCount: activeAfterRm.length,
        auditLines,
      };
      ctx.recorder.event('host-ledger.sequence', obs);

      const want = {
        stepTags: [
          ['cloud:aws', 'role:test'],
          ['billing:spot', 'cloud:aws', 'role:test'],
          ['billing:spot', 'cloud:aws'],
          ['billing:spot', 'cloud:aws'],
        ],
        stepStates: ['active', 'active', 'active', 'removed'],
        activeByTag: [{ host, state: 'active', tags: ['billing:spot', 'cloud:aws'] }],
        activeAfterRmCount: 0,
        auditLines: [
          `[#1] ${t1} GUARDIAN add ${host} state=active +[cloud:aws,role:test] -[-] tags=[cloud:aws,role:test] reason=sim-add`,
          `[#2] ${t2} GUARDIAN tag ${host} state=active +[billing:spot] -[-] tags=[billing:spot,cloud:aws,role:test] reason=sim-tag`,
          `[#3] ${t3} GUARDIAN untag ${host} state=active +[-] -[role:test] tags=[billing:spot,cloud:aws] reason=sim-untag`,
          `[#4] ${t4} GUARDIAN rm ${host} state=removed +[-] -[-] tags=[billing:spot,cloud:aws] reason=sim-rm`,
        ],
      };

      if (JSON.stringify(obs) !== JSON.stringify(want)) {
        return fail('host-ledger-sequence-mismatch', JSON.stringify({ obs, want }));
      }
      return { ok: true };
    },
  },
];
