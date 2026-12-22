import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

// Context-dependent repairs intentionally assert handoff, NOT successful autonomous repair.
const cases = [
  ['budget', 'gh-budget: GraphQL budget exhausted', 'gh-budget', 'retry'],
  ['network', 'ECONNRESET', 'network', 'retry'],
  ['lock', 'lock held by another worker', 'lock-held', 'retry'],
  ['dirty-rail', 'dirty rail checkout', 'dirty-rail', 'handoff'],
  ['remote-dirty', 'remote gate refused: dirty-tree; no local fallback', 'remote-dirty-tree', 'handoff'],
  ['conflict', 'CONFLICT (content): Merge conflict in package.json', 'version-conflict', 'handoff'],
  ['trailer', 'trailer-less push refused', 'missing-trailer', 'handoff'],
  ['host', 'host unavailable; no local fallback', 'host-unavailable', 'handoff'],
  ['unknown', 'unrecognized failure', 'unknown', 'handoff'],
  ['exhausted', 'gh-budget exhausted', 'gh-budget', 'exhausted'],
  ['stall', 'build waiting without output', 'unknown', 'stall'],
  ['security', 'gh-budget exhausted', 'gh-budget', 'security'],
  ['notify-retry', 'unrecognized failure', 'unknown', 'notify-retry'],
  ['gate', 'gh-budget exhausted', 'gh-budget', 'gate'],
] as const;

export const simWorldScenarios: SimWorldScenario[] = cases.map(([name, stderr, cause, outcome]) => ({
  id: name === 'unknown' ? 'GOAL-RELEASE-GRAPH-ARG-SELF-HEAL-2-PROOF' : `RELEASE-HEAL-2-${name.toUpperCase()}`,
  title: `Release supervisor: ${name}`,
  async run(ctx) {
    const root = ctx.universeRoot, version = '0.4.24';
    let now = new Date('2026-12-21T19:00:00Z');
    const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: now.toISOString(), publishAt: '2026-12-21T21:00:00Z' };
    const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
    const s = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, now, opts);
    for (const st of Object.values(s.steps)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
    const target = outcome === 'gate' ? 'publish' : 'dev-bump';
    s.steps[target] = { status: 'pending' }; s.steps.publish = { status: 'pending' };
    if (outcome === 'gate') now = new Date(clock.publishAt);
    if (outcome === 'stall') {
      s.steps['dev-bump'] = { status: 'running', pid: 12345, startedAt: now.toISOString(), lastOutputAt: now.toISOString(), logSize: Buffer.byteLength(stderr) };
      mkdirSync(join(root, 'release-graph', version, 'logs'), { recursive: true });
      writeFileSync(join(root, 'release-graph', version, 'logs', 'dev-bump.log'), stderr);
      now = new Date(now.getTime() + 6 * 60_000);
    }
    saveRun(root, s);
    const cards: Array<{ key: string; body: string; at: number }> = [];
    let sends = 0, attempts = 0, firstStop = 0;
    const starts: string[] = [];
    const d: ExecDeps = {
      stateRoot: root, now: () => now, mode: () => 'live', planOptions: opts,
      // Disable the older network ladder so the synthetic hard stop reaches this supervisor.
      healPolicy: { deadPid: { maxRetries: 0 }, network: { maxRetries: 0, waitMin: 1, giveUpAfterMin: 1, patterns: [], tailBytes: 8192 }, neverRetry: [] },
      probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null,
        cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
        publishedVersions: async () => [], installedVersion: async () => null },
      detect: async () => null, alive: () => outcome === 'stall', post: () => 'fixture-mail', networkUp: () => true,
      incident: async (key, body) => {
        if (++sends === 1 && outcome === 'notify-retry') return false;
        cards.push({ key, body, at: now.getTime() }); return true;
      },
      start: (step, _cmd, log, rc, security) => {
        starts.push(step.id);
        const failed = step.id === target && (++attempts === 1 || outcome !== 'retry');
        writeFileSync(log, failed ? stderr : 'completed'); writeFileSync(rc, failed ? '1' : '0');
        if (outcome === 'security') writeFileSync(security, 'security finding');
        return 12345;
      },
    };
    for (let i = 0; i < 12; i++) {
      await tickRelease(version, d);
      if (loadRun(root, version)?.hardStop && !firstStop) firstStop = now.getTime();
      now = new Date(now.getTime() + 30_000);
    }
    const rows = readLedger(root, version), heals = rows.filter(r => r.kind === 'supervisor-heal');
    const fail = (message: string) => ({ ok: false as const, diff: `${name}: ${message}; ${JSON.stringify({ attempts, cards, heals })}` });
    if (outcome === 'retry') {
      now = new Date(clock.publishAt);
      for (let i = 0; i < 3; i++) await tickRelease(version, d);
      if (loadRun(root, version)?.steps.publish?.status !== 'done' || heals.length !== 1 || heals[0]?.cause !== cause) return fail('recovery did not reach publish');
      const resume = rows.find(r => r.kind === 'resumed');
      if (!resume || (resume.markedDone as string[]).length) return fail('resume invented a gate receipt');
    } else if (outcome !== 'security') {
      if (cards.length !== 1 || !cards[0]!.body.includes(`Cause: ${cause}`) || !cards[0]!.body.includes(stderr) || !cards[0]!.body.includes('ETA impact')) return fail('incident evidence/dedupe');
      if (outcome !== 'exhausted' && firstStop && cards[0]!.at - firstStop > 120_000) return fail('incident exceeded two minutes');
      if (outcome === 'stall' && (cards[0]!.at !== Date.parse(clock.cutAt) + 6 * 60_000 || starts.includes('dev-bump'))) return fail('stall missed or duplicated live process');
      if (outcome === 'exhausted' && heals.length !== 2) return fail('retry budget');
      if (outcome !== 'exhausted' && heals.length) return fail('unsafe repair');
      if (outcome !== 'gate' && starts.includes('publish')) return fail('publish bypassed stop');
    } else if (heals.length || starts.includes('publish')) return fail('security stop reopened');
    return { ok: true };
  },
}));
