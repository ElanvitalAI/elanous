// SIM-WORLD supervisors · INDEX-RETIRE-NEEDS-ACT-COVER (0.4.7 P1 · OP)
// Proves across 5 seeds:
// 1. C1/C5 false-positive retire scenes never emit `retire` when `keep` does not cover candidate action edges.
// 2. Units sharing target only without action+cos/bm25 overlap never cluster.
// 3. Day-without-Month one-shot launchd plists are flagged.
// 4. Loop-agent layer 3-checks (KPI->action, >=2 actions, memory usage) classify compliant vs non-compliant agents.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { analyze, collectUnits, loadOntology, writeIndex } from '../../../kit/supervisor-index/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const put = (p: string, s: string) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, s);
};

async function sceneIndexRetireNeedsActCover(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `idx-retire-s${seed}`);
  const repo = join(root, 'repo');
  const seats = join(root, 'seat-state');
  const launchd = join(root, 'LaunchAgents');

  // C1 pair: identical watched target + overlapping nudge text, but candidate adds `reap` action edge.
  put(
    join(repo, `graphs/loop-agents/c1-keep-s${seed}/agent.yaml`),
    `apiVersion: elanous/loop-agent@3
manifest: { name: c1-keep-s${seed}, version: 1.0.0 }
card:
  name: c1-keep-s${seed}
  role: "답 없는 우편 inbox ack SLA 감시 재촉 깨움 seed${seed}"
  subject: "답 없는 우편 inbox ack SLA"
  actions: [nudge-mail, notify-seat]
policies: { lesson_cap: 12, knowhow_cap: 5 }
kpis: [{ name: unanswered_s${seed}, at_most: 0 }]
`,
  );
  put(
    join(repo, `graphs/loop-agents/c1-cand-s${seed}/agent.yaml`),
    `apiVersion: elanous/loop-agent@3
manifest: { name: c1-cand-s${seed}, version: 1.0.0 }
card:
  name: c1-cand-s${seed}
  role: "답 없는 우편 inbox ack SLA 감시 재촉 깨움 회수 reap cleanup seed${seed}"
  subject: "답 없는 우편 inbox ack SLA"
  actions: [nudge-mail, reap-stale]
policies: { lesson_cap: 12 }
kpis: [{ name: stale_s${seed}, at_most: 0 }]
`,
  );

  // C5 pair: same target (`runs`), disjoint actions (`judge` vs `reap`)
  put(
    join(repo, `graphs/loop-agents/c5-a-s${seed}/agent.yaml`),
    `apiVersion: elanous/loop-agent@3
manifest: { name: c5-a-s${seed}, version: 1.0.0 }
card:
  name: c5-a-s${seed}
  role: "run-ledger 판정 sign green waiver"
  subject: "run-ledger"
  actions: [judge-run, sign-green]
policies: { lesson_cap: 8 }
kpis: [{ name: judge_s${seed}, at_most: 0 }]
`,
  );
  put(
    join(repo, `graphs/loop-agents/c5-b-s${seed}/agent.yaml`),
    `apiVersion: elanous/loop-agent@3
manifest: { name: c5-b-s${seed}, version: 1.0.0 }
card:
  name: c5-b-s${seed}
  role: "run-ledger 좀비 kill cleanup"
  subject: "run-ledger"
  actions: [kill-zombie]
kpis: [{ name: zombie_s${seed}, at_most: 0 }]
`,
  );

  put(
    join(launchd, `com.elanous.oneshot-s${seed}.plist`),
    `<plist version="1.0"><dict><key>Label</key><string>com.elanous.oneshot-s${seed}</string><key>StartCalendarInterval</key><dict><key>Day</key><integer>${seed + 10}</integer></dict></dict></plist>`,
  );

  const onto = loadOntology();
  const { units, scriptText } = await collectUnits(
    { repoRoot: repo, seatStateRoot: seats, launchdDir: launchd, now: new Date('2026-12-01T00:00:00Z') },
    onto,
  );
  const db = writeIndex(':memory:', units, onto, []);
  try {
    const a = await analyze(db, { now: new Date('2026-12-01T00:00:00Z'), codeText: scriptText });
    // C1 false-retire check
    const c1Retired = a.clusters.some(
      (c) => c.keep === `agent:c1-keep-s${seed}` && c.retire.includes(`agent:c1-cand-s${seed}`),
    );
    if (c1Retired) {
      return fail('c1-false-retire', 'c1-keep must not retire c1-cand because reap action edge is uncovered');
    }
    // C5 false-cluster check
    const c5Clustered = a.clusters.some(
      (c) => c.units.includes(`agent:c5-a-s${seed}`) && c.units.includes(`agent:c5-b-s${seed}`),
    );
    if (c5Clustered) {
      return fail('c5-target-only-cluster', 'c5-a and c5-b must not cluster by target alone');
    }
    if (a.oneShotLaunchdWarnings.length !== 1 || a.oneShotLaunchdWarnings[0]?.day !== seed + 10) {
      return fail('oneshot-launchd-missed', JSON.stringify(a.oneShotLaunchdWarnings));
    }
    const keepLayer = a.layerChecks.find((l) => l.unit === `agent:c1-keep-s${seed}`);
    const weakLayer = a.layerChecks.find((l) => l.unit === `agent:c5-b-s${seed}`);
    if (!keepLayer?.pass || weakLayer?.pass !== false) {
      return fail('layer-check-mismatch', JSON.stringify({ keepLayer, weakLayer }));
    }

    ctx.recorder.event('sup:index-retire-needs-act-cover', {
      seed,
      engine: ctx.engine,
      clusters: a.clusters.length,
      oneShotWarnings: a.oneShotLaunchdWarnings.length,
      layerChecksPassed: a.layerChecks.filter((l) => l.pass).length,
    });
    return { ok: true };
  } finally {
    db.close();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'INDEX-RETIRE-NEEDS-ACT-COVER',
    title: 'INDEX-RETIRE-NEEDS-ACT-COVER: blocks uncovered retire (C1/C5), flags Day-without-Month launchd, runs layer 3-checks across 5 seeds',
    run: sceneIndexRetireNeedsActCover,
  },
];
