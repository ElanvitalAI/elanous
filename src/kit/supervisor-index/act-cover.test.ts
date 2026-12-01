import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkRetireActCoverage,
  detectMonthlyOneShotLaunchd,
  evaluateLoopAgentLayerCheck,
  scanLaunchdDirForMonthlyOneShots,
} from './act-cover.js';
import { analyze, collectUnits, loadOntology, writeIndex } from './index.js';

const temps: string[] = [];
const put = (p: string, s: string) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, s);
};

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('INDEX-RETIRE-NEEDS-ACT-COVER', () => {
  test('C1/C5 regression: never emits retire when keep misses candidate action edges, and never clusters on target alone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'idx-act-cover-'));
    temps.push(root);
    const repo = join(root, 'repo');
    const seats = join(root, 'seat-state');
    const launchd = join(root, 'LaunchAgents');

    // C1 scenario: both agents watch `mail` and nudge unanswered mail,
    // BUT `mail-reaper` ALSO performs `reap-quarantine` (ontology action `reap`) which `mail-nudge` lacks.
    // Even if clustered, `mail-nudge` does NOT cover `reap` -> MUST NOT emit retire for `mail-reaper`.
    put(
      join(repo, 'graphs/loop-agents/mail-nudge/agent.yaml'),
      `apiVersion: elanous/loop-agent@3
manifest: { name: mail-nudge, version: 1.0.0 }
supervisor: { duty: mail }
card:
  name: mail-nudge
  role: "답 없는 우편 inbox ack SLA 를 감시하고 재촉 깨움 보낸다"
  subject: "답 없는 우편 inbox ack SLA"
  actions: [nudge-mail, notify-owner]
policies: { lesson_cap: 12, knowhow_cap: 5 }
kpis: [{ name: unanswered_mail, at_most: 0 }]
`,
    );
    put(
      join(repo, 'graphs/loop-agents/mail-reaper/agent.yaml'),
      `apiVersion: elanous/loop-agent@3
manifest: { name: mail-reaper, version: 1.0.0 }
supervisor: { duty: mail }
card:
  name: mail-reaper
  role: "답 없는 우편 inbox ack SLA 를 감시하고 재촉 깨움 및 좀비 회수 reap 정리 quarantine"
  subject: "답 없는 우편 inbox ack SLA"
  actions: [nudge-mail, reap-quarantine]
policies: { lesson_cap: 12 }
kpis: [{ name: stale_mail_reap, at_most: 0 }]
`,
    );

    // C5 scenario: two units watch the SAME target (`runs`), but perform completely different actions
    // (`judge` vs `reap`) and low lexical overlap -> MUST NOT cluster together on target alone.
    put(
      join(repo, 'graphs/loop-agents/runs-judger/agent.yaml'),
      `apiVersion: elanous/loop-agent@3
manifest: { name: runs-judger, version: 1.0.0 }
card:
  name: runs-judger
  role: "run-ledger 판정 sign green waiver"
  subject: "run-ledger"
  actions: [judge-run, sign-green]
policies: { lesson_cap: 10 }
kpis: [{ name: unsigned_runs, at_most: 0 }]
`,
    );
    put(
      join(repo, 'graphs/loop-agents/runs-reaper/agent.yaml'),
      `apiVersion: elanous/loop-agent@3
manifest: { name: runs-reaper, version: 1.0.0 }
card:
  name: runs-reaper
  role: "run-ledger 좀비 프로세스 kill cleanup"
  subject: "run-ledger"
  actions: [kill-zombie]
kpis: [{ name: zombie_runs, at_most: 0 }]
`,
    );

    // Recurring "one-shot" launchd plist: Day=15 without Month -> re-fires every month!
    put(
      join(launchd, 'com.elanous.oneshot-bad.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>com.elanous.oneshot-bad</string>
  <key>StartCalendarInterval</key>
  <dict><key>Day</key><integer>15</integer><key>Hour</key><integer>4</integer></dict>
</dict></plist>`,
    );
    // Safe launchd plist: specifies both Month and Day
    put(
      join(launchd, 'com.elanous.oneshot-ok.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>com.elanous.oneshot-ok</string>
  <key>StartCalendarInterval</key>
  <dict><key>Month</key><integer>12</integer><key>Day</key><integer>15</integer></dict>
</dict></plist>`,
    );

    const onto = loadOntology();
    const { units, scriptText } = await collectUnits(
      { repoRoot: repo, seatStateRoot: seats, launchdDir: launchd, now: new Date('2026-12-01T00:00:00Z') },
      onto,
    );
    const db = writeIndex(':memory:', units, onto, []);
    try {
      const a = await analyze(db, { now: new Date('2026-12-01T00:00:00Z'), codeText: scriptText });

      // C1 check: if mail-nudge and mail-reaper clustered, neither may retire the other unless all action edges are covered
      for (const c of a.clusters) {
        if (c.units.includes('agent:mail-reaper') && c.keep === 'agent:mail-nudge') {
          expect(c.retire).not.toContain('agent:mail-reaper');
          expect(c.retireBlocked?.some((b) => b.unit === 'agent:mail-reaper' && b.uncoveredActs.includes('reap'))).toBe(true);
        }
      }
      // C5 check: runs-judger and runs-reaper MUST NOT cluster on shared target `runs` alone
      expect(a.clusters.some((c) => c.units.includes('agent:runs-judger') && c.units.includes('agent:runs-reaper'))).toBe(false);

      // Launchd Day-without-Month recurring one-shot warning detected
      expect(a.oneShotLaunchdWarnings.map((w) => w.id)).toEqual(['launchd:com.elanous.oneshot-bad']);
      expect(a.oneShotLaunchdWarnings[0]?.day).toBe(15);

      // Daily loop-agent layer 3-checks: mail-nudge passes all 3; runs-reaper fails minTwoActions & usesMemory
      const nudgeCheck = a.layerChecks.find((l) => l.unit === 'agent:mail-nudge');
      expect(nudgeCheck).toMatchObject({ pass: true, kpiToAction: true, minTwoActions: true, usesMemory: true });
      const reaperCheck = a.layerChecks.find((l) => l.unit === 'agent:runs-reaper');
      expect(reaperCheck).toMatchObject({ pass: false, kpiToAction: true, minTwoActions: false, usesMemory: false });
    } finally {
      db.close();
    }
  });

  test('unit helpers verify act coverage, monthly one-shot launchd scan, and 3-check layer verdict', () => {
    const blocked = checkRetireActCoverage({
      keep: 'agent:a',
      candidate: 'agent:b',
      keepOntoActs: new Set(['nudge']),
      candidateOntoActs: new Set(['nudge', 'reap']),
      keepRawActs: new Set(['wake']),
      candidateRawActs: new Set(['wake', 'kill']),
    });
    expect(blocked.covered).toBe(false);
    expect(blocked.uncoveredActs).toEqual(['reap']);

    const covered = checkRetireActCoverage({
      keep: 'agent:a',
      candidate: 'agent:b',
      keepOntoActs: new Set(['nudge', 'reap']),
      candidateOntoActs: new Set(['nudge']),
      keepRawActs: new Set(['wake', 'kill']),
      candidateRawActs: new Set(['wake']),
    });
    expect(covered.covered).toBe(true);

    expect(detectMonthlyOneShotLaunchd('launchd:x', '<key>StartCalendarInterval</key><dict><key>Day</key><integer>3</integer></dict>')?.day).toBe(3);
    expect(detectMonthlyOneShotLaunchd('launchd:y', '<key>StartCalendarInterval</key><dict><key>Month</key><integer>12</integer><key>Day</key><integer>3</integer></dict>')).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), 'launchd-scan-'));
    temps.push(dir);
    writeFileSync(join(dir, 'one.plist'), '<key>StartCalendarInterval</key><dict><key>Day</key><integer>9</integer></dict>');
    expect(scanLaunchdDirForMonthlyOneShots(dir).length).toBe(1);

    const failLayer = evaluateLoopAgentLayerCheck({
      unit: 'agent:weak',
      kpis: new Set(['k1']),
      rawActions: new Set(['only-one']),
      ontoActions: new Set(['mail']),
      policyKeys: new Set([]),
      docText: 'plain worker',
    });
    expect(failLayer.pass).toBe(false);
    expect(failLayer.failures.length).toBe(2);
  });
});
