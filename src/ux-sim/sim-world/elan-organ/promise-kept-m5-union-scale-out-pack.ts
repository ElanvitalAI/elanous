// PROMISE-KEPT-M5-UNION-SCALE-OUT-PACK — Union scale-out pack passes all five scenes and records N>=5 across >=2 hosts in one receipt
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_SCENES = [
  'M5-UNION-SCALE-OUT-PACK',
  'M5-UNION-HOST-LOSS',
  'M5-UNION-SPOT',
  'M5-UNION-PARTIAL',
  'M5-UNION-LESSON',
] as const;

// Count identities, not receipt entries; blank identities cannot identify a member.
export function distinctMemberIds(entries: readonly { part?: string }[]): string[] {
  return [...new Set(entries.map(entry => entry.part).filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-M5-UNION-SCALE-OUT-PACK',
    title: 'Union scale-out pack passes all five scenes and records N>=5 across >=2 hosts in one receipt',
    async run(ctx) {
      const result = await runSimKit({
        ref: 'elan-organ/union-scale-out',
        seeds: [ctx.seed],
        engine: 'graph',
        isolate: 'inline',
        parent: join(ctx.universeRoot, 'pack'),
        publish: () => null,
        sourceHead: null,
        isolationDeps: { lockParent: join(ctx.universeRoot, 'locks'), portFree: async () => true },
      });

      const scenesOk = result.graphStatus === 'done'
        && result.receipt.verdict === 'green'
        && result.receipt.scenes.length === 5
        && EXPECTED_SCENES.every(id => result.receipt.scenes.includes(id))
        && result.receipt.totals.runs === 5
        && result.receipt.totals.pass === 5
        && result.receipt.totals.failures === 0;

      const packRow = result.receipt.runs.find(r => r.scene === 'M5-UNION-SCALE-OUT-PACK' && r.seed === ctx.seed);
      const ledgerPath = packRow
        ? join(dirname(packRow.summaryPath), '.universe', 'M5-UNION-SCALE-OUT-PACK', 'union.jsonl')
        : '';

      if (!scenesOk || !ledgerPath || !existsSync(ledgerPath)) {
        ctx.recorder.event('simkit.metric', { tasks: 5, completed: result.receipt.totals.pass, hints: 0, calls: result.receipt.totals.runs });
        return simWorldFailure(
          'union-scale-out pack did not pass all 5 scenes with a receipt',
          JSON.stringify({ graphStatus: result.graphStatus, verdict: result.receipt.verdict, totals: result.receipt.totals, ledgerExists: Boolean(ledgerPath && existsSync(ledgerPath)) }),
        );
      }

      const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as {
        status?: string;
        host?: string;
        details?: {
          parts?: { part?: string; host?: string }[];
          aggregate?: { members?: { part?: string; host?: string }[] };
        };
      });

      const row = rows[0];
      const parts = row?.details?.parts ?? [];
      const partHosts = [...new Set(parts.map(p => p.host).filter((h): h is string => typeof h === 'string' && h.length > 0))];
      const partIds = distinctMemberIds(parts);
      const members = row?.details?.aggregate?.members ?? [];
      const memberHosts = [...new Set(members.map(m => m.host).filter((h): h is string => typeof h === 'string' && h.length > 0))];
      const memberIds = distinctMemberIds(members);

      const receiptOk = rows.length === 1
        && row?.status === 'PASS'
        && typeof row?.host === 'string' && row.host.length > 0
        && parts.length >= 5
        && partIds.length >= 5
        && parts.every(p => typeof p.host === 'string' && p.host.length > 0)
        && partHosts.length >= 2
        && members.length >= 5
        && memberIds.length >= 5
        && members.every(m => typeof m.host === 'string' && m.host.length > 0)
        && memberHosts.length >= 2;

      ctx.recorder.event('union.pack.verified', {
        scenes: result.receipt.scenes,
        totals: result.receipt.totals,
        receipts: rows.length,
        host: row?.host ?? null,
        parts: parts.length,
        partIds,
        partHosts,
        members: members.length,
        memberIds,
        memberHosts,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: 5,
        completed: result.receipt.totals.pass,
        hints: 0,
        calls: result.receipt.totals.runs,
      });

      if (!receiptOk) {
        return simWorldFailure(
          'union-scale-out receipt missing N>=5 members across >=2 distinct hosts',
          JSON.stringify({ receipts: rows.length, host: row?.host, parts: parts.length, partIds, partHosts, members: members.length, memberIds, memberHosts }),
        );
      }
      return { ok: true };
    },
  },
];
