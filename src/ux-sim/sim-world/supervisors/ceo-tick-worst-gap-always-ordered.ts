// CEO-TICK-WORST-GAP-ALWAYS-ORDERED — OP tick issues revival and orders both below-target KPIs with owner and deadline
// Exercises the shipped entry `runCeoTick` against isolated synthetic state in `ctx.universeRoot` with independent literal expectations.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import type { SimWorldScenario } from '../types.js';

const EXPECTED_DEAD_ORGAN = 'TRAIN-MANAGER';
const EXPECTED_ORDER_DUE_MIN = 30;
const EXPECTED_COOLDOWN_MIN = 120;
const EXPECTED_TICKS_REL = 'elan/organs/op/ceo-ticks.jsonl';
const EXPECTED_KPI_OWNERS = {
  greens_per_hour: 'COS',
  lands_per_hour: 'TRAIN-MANAGER',
} as const;

const INPUT_FILES = [
  'loop-agents/guardian/last-pulse.json',
  'loop-agents/fed-auditor/homeostasis/latest.md',
  'loop-agents/train-manager/train-supervision.json',
  'loop-agents/run-doctor/last-tick.json',
  'loop-agents/review-loop/last-tick.json',
  'loop-agents/steward-mail/last-tick.json',
  'loop-agents/gate-desk/last-tick.json',
  'loop-agents/guardian/last-tick.json',
  'loop-agents/tc-super-agent/last-tick.json',
  'loop-agents/judge-butler/last-tick.json',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CEO-TICK-WORST-GAP-ALWAYS-ORDERED',
    title: 'OP tick issues revival and orders both below-target KPIs with owner and deadline',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'ceo-tick-worst-gap-'));
      const failures: string[] = [];
      const check = (part: string, ok: boolean, expected: string, observed: unknown) => {
        if (!ok) failures.push(`${part}: expected ${expected}, observed ${JSON.stringify(observed)}`);
      };
      try {
        const t0 = Date.parse('2026-12-25T10:00:00Z');
        const touch = (rel: string, atMs: number) => {
          const p = join(root, rel);
          mkdirSync(dirname(p), { recursive: true });
          writeFileSync(p, '{}');
          utimesSync(p, atMs / 1000, atMs / 1000);
        };
        const prepare = (atMs: number, deadOrganStale: boolean) => {
          for (const rel of INPUT_FILES) {
            const isDead = deadOrganStale && rel === 'loop-agents/train-manager/train-supervision.json';
            touch(rel, isDead ? atMs - 60 * 60_000 : atMs);
          }
        };

        const sent: string[][] = [];
        let revives = 0;
        const door = (argv: readonly string[]) => {
          sent.push([...argv]);
          return { rc: 0, out: `posted #${100 + sent.length}` };
        };
        const tick = async (atMs: number, deadOrganStale: boolean) => {
          prepare(atMs, deadOrganStale);
          return runCeoTick({
            root,
            nowMs: atMs,
            version: '0.4.28',
            door,
            detach: async () => {
              revives++;
              return { rc: 0, out: 'started', pid: 12345 };
            },
            ports: {
              fedKpi: () => ({ landedPerHour: 0, aux: { greens: 2 } }),
              loadPerCpu: () => 0,
              replies: () => [],
            },
            mapAudit: {},
            revivalProbe: () => ({ timeoutSec: 3600, cadenceMin: 15, alive: true }),
          });
        };

        const ledger = () =>
          readFileSync(join(root, EXPECTED_TICKS_REL), 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line));

        // Tick 1 (U1 & C1): one dead organ + both judgment and landing KPIs below target
        const first = await tick(t0, true);
        const firstPosts = sent.slice();
        const rowsAfterFirst = ledger();
        const firstSaved = rowsAfterFirst[0];

        check(
          'U1-revival',
          revives === 1 &&
            first.heal?.key === `elans-down:${EXPECTED_DEAD_ORGAN}` &&
            firstSaved?.heal?.key === `elans-down:${EXPECTED_DEAD_ORGAN}`,
          `1 revival for ${EXPECTED_DEAD_ORGAN} in tick and ceo-ticks.jsonl`,
          { revives, heal: first.heal?.key, savedHeal: firstSaved?.heal?.key },
        );

        const deadlineText = `기한 ${EXPECTED_ORDER_DUE_MIN}분`;
        for (const [kpiKey, expectedOwner] of Object.entries(EXPECTED_KPI_OWNERS)) {
          const expectedHealKey = `kpi-below-target:${kpiKey}`;
          const savedRows = (firstSaved?.also ?? []).filter((h: { key?: string }) => h.key === expectedHealKey);
          const delivered = firstPosts.filter(
            (argv) =>
              argv[0] === 'msg' &&
              argv[1] === 'post' &&
              argv[argv.indexOf('--to') + 1] === expectedOwner &&
              (argv[argv.indexOf('--body') + 1] ?? '').includes(kpiKey) &&
              (argv[argv.indexOf('--body') + 1] ?? '').includes(deadlineText),
          );
          const ledgerValid =
            savedRows.length === 1 &&
            savedRows[0].owner === expectedOwner &&
            Array.isArray(savedRows[0].argv) &&
            savedRows[0].argv.some((arg: string) => arg.includes(deadlineText));

          check(
            `C1-${kpiKey}`,
            ledgerValid,
            `1 ceo-ticks.jsonl row with owner ${expectedOwner} and deadline ${deadlineText}`,
            savedRows,
          );
          check(
            `U1-${kpiKey}`,
            ledgerValid && delivered.length === 1,
            `1 order delivered to ${expectedOwner} with ${deadlineText} and recorded in ceo-ticks.jsonl`,
            { delivered, savedRows },
          );
        }

        // Tick 2 (E1): before policy reissue cooldown (120m) expires, same KPIs stay below target
        sent.length = 0;
        const beforeCooldownMs = Math.floor(EXPECTED_COOLDOWN_MIN / 4) * 60_000; // 30m < 120m
        await tick(t0 + beforeCooldownMs, true);
        const rowsAfterSecond = ledger();
        const secondSaved = rowsAfterSecond[1];

        for (const kpiKey of Object.keys(EXPECTED_KPI_OWNERS)) {
          const expectedHealKey = `kpi-below-target:${kpiKey}`;
          const saved = (secondSaved?.also ?? []).find((h: { key?: string }) => h.key === expectedHealKey);
          const duplicatePosts = sent.filter((argv) => (argv[argv.indexOf('--body') + 1] ?? '').includes(kpiKey));
          check(
            `E1-${kpiKey}`,
            saved?.held === 'cooldown' && duplicatePosts.length === 0,
            'held=cooldown in ceo-ticks.jsonl and 0 duplicate messages sent',
            { held: saved?.held, duplicatePosts },
          );
        }

        ctx.recorder.event('ceo-tick.worst-gap-always-ordered', {
          seed: ctx.seed,
          revives,
          firstPosts: firstPosts.length,
          secondPosts: sent.length,
          failures: failures.length,
        });

        return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
