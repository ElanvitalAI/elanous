// PROMISE-KEPT-RELEASE-GRAPH-ARG-SELF-HEAL-2 — Release supervisor heals dirty-rail and version-conflict and preserves gates
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopReleasePolicy } from '../../../../scripts/release-loop/desktop-build-node.js';
import { createRun, loadRun, readLedger, saveRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface CaseSpec {
  name: string;
  stderr: string;
  cause: string;
  recipe?: string;
  outcome: 'retry' | 'handoff' | 'exhausted' | 'stall' | 'security' | 'gate';
}

const CASES: readonly CaseSpec[] = [
  { name: 'dirty-rail', stderr: 'dirty rail checkout', cause: 'dirty-rail', recipe: 'rail-install-preserve-dirty-patch', outcome: 'retry' },
  { name: 'version-conflict', stderr: 'CONFLICT (content): Merge conflict in package.json', cause: 'version-conflict', recipe: 'smart-merge-version-pr', outcome: 'retry' },
  { name: 'unknown', stderr: 'unrecognized failure', cause: 'unknown', outcome: 'handoff' },
  { name: 'exhausted', stderr: 'gh-budget exhausted', cause: 'gh-budget', outcome: 'exhausted' },
  { name: 'stall', stderr: 'build waiting without output', cause: 'unknown', outcome: 'stall' },
  { name: 'security', stderr: 'gh-budget exhausted', cause: 'gh-budget', outcome: 'security' },
  { name: 'gate', stderr: 'gh-budget exhausted', cause: 'gh-budget', outcome: 'gate' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-RELEASE-GRAPH-ARG-SELF-HEAL-2',
    title: 'Release supervisor heals dirty-rail and version-conflict and preserves gates',
    async run(ctx) {
      for (const spec of CASES) {
        const root = join(ctx.universeRoot, spec.name);
        mkdirSync(root, { recursive: true });
        const version = '0.4.28';
        let now = new Date('2026-12-21T19:00:00Z');
        const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: now.toISOString(), publishAt: '2026-12-21T21:00:00Z' };
        const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
        const s = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, now, opts);
        for (const st of Object.values(s.steps)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
        const target = spec.outcome === 'gate' ? 'publish' : 'dev-bump';
        s.steps[target] = { status: 'pending' };
        s.steps.publish = { status: 'pending' };
        if (spec.outcome === 'gate') now = new Date(clock.publishAt);
        if (spec.outcome === 'stall') {
          s.steps['dev-bump'] = { status: 'running', pid: 12345, startedAt: now.toISOString(), lastOutputAt: now.toISOString(), logSize: Buffer.byteLength(spec.stderr) };
          mkdirSync(join(root, 'release-graph', version, 'logs'), { recursive: true });
          writeFileSync(join(root, 'release-graph', version, 'logs', 'dev-bump.log'), spec.stderr);
          now = new Date(now.getTime() + 6 * 60_000);
        }
        saveRun(root, s);

        const cards: Array<{ key: string; body: string; at: number }> = [];
        let attempts = 0;
        let firstStop = 0;
        const starts: string[] = [];
        const d: ExecDeps = {
          stateRoot: root,
          now: () => now,
          mode: () => 'live',
          planOptions: opts,
          healPolicy: { deadPid: { maxRetries: 0 }, network: { maxRetries: 0, waitMin: 1, giveUpAfterMin: 1, patterns: [], tailBytes: 8192 }, neverRetry: [] },
          probes: {
            now: () => now,
            readJson: () => null,
            readLines: () => [],
            mtimeMs: () => null,
            watch: async () => null,
            cells: async () => [],
            idleSeats: async () => [],
            landedCount: async () => 0,
            handsUpCount: async () => 0,
            publishedVersions: async () => [],
            installedVersion: async () => null,
          },
          detect: async () => null,
          alive: () => spec.outcome === 'stall',
          post: () => 'fixture-mail',
          networkUp: () => true,
          incident: async (key, body) => {
            cards.push({ key, body, at: now.getTime() });
            return true;
          },
          start: (step, _cmd, log, rc, security) => {
            starts.push(step.id);
            const failed = step.id === target && (++attempts === 1 || spec.outcome !== 'retry');
            writeFileSync(log, failed ? spec.stderr : 'completed');
            writeFileSync(rc, failed ? '1' : '0');
            if (spec.outcome === 'security') writeFileSync(security, 'security finding');
            return 12345;
          },
        };

        for (let i = 0; i < 12; i++) {
          await tickRelease(version, d);
          if (loadRun(root, version)?.hardStop && !firstStop) firstStop = now.getTime();
          now = new Date(now.getTime() + 30_000);
        }

        const rows = readLedger(root, version);
        const heals = rows.filter(r => r.kind === 'supervisor-heal');
        if (spec.outcome === 'retry') {
          now = new Date(clock.publishAt);
          for (let i = 0; i < 3; i++) await tickRelease(version, d);
          const finalState = loadRun(root, version);
          const resume = rows.find(r => r.kind === 'resumed');
          if (firstStop <= 0 || finalState?.steps.publish?.status !== 'done' || !starts.includes('publish') || starts.filter(id => id === 'dev-bump').length !== 2 || heals.length !== 1 || heals[0]?.cause !== spec.cause || heals[0]?.recipe !== spec.recipe || Date.parse(String(heals[0]!.at)) !== firstStop + 30_000) {
            return simWorldFailure(
              `${spec.name}: expected 1-tick wakeup, heal recipe ${spec.recipe}, and publish done`,
              `${spec.name}: firstStop=${firstStop} heals=${JSON.stringify(heals)} starts=${JSON.stringify(starts)} cards=${cards.length} publish=${finalState?.steps.publish?.status}`,
            );
          }
          if (!resume || (resume.markedDone as string[]).length !== 0) {
            return simWorldFailure(`${spec.name}: resume must not skip gates`, `${spec.name}: resume=${JSON.stringify(resume)}`);
          }
          if (cards.length !== 0) {
            return simWorldFailure(`${spec.name}: recoverable failure raised unexpected incident`, `${spec.name}: cards=${cards.length}`);
          }
        } else if (spec.outcome !== 'security') {
          if (cards.length !== 1 || !cards[0]!.body.includes(`Cause: ${spec.cause}`) || !cards[0]!.body.includes(spec.stderr) || !cards[0]!.body.includes('ETA impact')) {
            return simWorldFailure(`${spec.name}: incident evidence/dedupe mismatch`, `${spec.name}: cards=${JSON.stringify(cards)}`);
          }
          if (spec.outcome !== 'exhausted' && firstStop && cards[0]!.at - firstStop > 120_000) {
            return simWorldFailure(`${spec.name}: incident exceeded two minutes`, `${spec.name}: delay=${cards[0]!.at - firstStop}`);
          }
          if ((spec.name === 'unknown' || spec.outcome === 'gate') && firstStop && cards[0]!.at !== firstStop) {
            return simWorldFailure(`${spec.name}: supervisor did not wake within one tick`, `${spec.name}: firstStop=${firstStop} cardAt=${cards[0]!.at}`);
          }
          if (spec.outcome === 'stall' && (cards[0]!.at !== Date.parse(clock.cutAt) + 6 * 60_000 || starts.includes('dev-bump'))) {
            return simWorldFailure(`${spec.name}: stall missed or duplicated live process`, `${spec.name}: at=${cards[0]!.at}`);
          }
          if (spec.outcome === 'exhausted' && heals.length !== 2) {
            return simWorldFailure(`${spec.name}: expected 2 heal attempts before incident`, `${spec.name}: heals=${heals.length}`);
          }
          if (spec.outcome !== 'exhausted' && heals.length !== 0) {
            return simWorldFailure(`${spec.name}: unexpected heal`, `${spec.name}: heals=${JSON.stringify(heals)}`);
          }
          if (spec.outcome !== 'gate' && starts.includes('publish')) {
            return simWorldFailure(`${spec.name}: publish bypassed stop`, `${spec.name}: starts=${JSON.stringify(starts)}`);
          }
        } else if (heals.length !== 0 || starts.includes('publish')) {
          return simWorldFailure(`${spec.name}: security stop reopened`, `${spec.name}: heals=${heals.length}`);
        }
        ctx.recorder.event('case-verified', { case: spec.name, outcome: spec.outcome, heals: heals.length, cards: cards.length });
      }
      // The desktop signing/notarization gate is embedded in desktop-build, not a
      // pair of release graph steps. Exercise it without manufacturing its receipt.
      // This deliberately remains red if publish can pass an unverified build.
      const gateFailures: string[] = [];
      for (const { stderr, refuse } of [
        { stderr: 'dirty rail checkout', refuse: false },
        { stderr: 'CONFLICT (content): Merge conflict in package.json', refuse: false },
        { stderr: 'dirty rail checkout', refuse: true },
      ]) {
        const root = join(ctx.universeRoot, `gate-proof-${stderr.startsWith('dirty') ? 'dirty' : 'version'}-${refuse ? 'refuse' : 'success'}`);
        mkdirSync(root, { recursive: true });
        const version = '0.4.28';
        let now = new Date('2026-12-21T19:00:00Z');
        const clock = { rehearsalAt: '2026-12-21T18:00:00Z', cutAt: now.toISOString(), publishAt: '2026-12-21T21:00:00Z' };
        const opts = { repo: root, seatState: root, instanceRoot: root, railHqHost: null };
        const state = createRun(root, { version, quick: true, clock, prepDir: join(root, 'prep'), notesFile: join(root, 'notes') }, now, opts);
        for (const [id, st] of Object.entries(state.steps)) {
          if (!['prepare', 'desktop-build', 'publish'].includes(id)) { st.status = 'done'; st.by = 'synthetic-receipt'; }
        }
        saveRun(root, state);
        const policy = desktopReleasePolicy();
        const commit = 'a'.repeat(40);
        const prep = join(root, 'prep');
        mkdirSync(join(prep, policy.cli_dir), { recursive: true });
        writeFileSync(join(prep, policy.cli_dir, policy.cli_package), 'fixture');
        writeFileSync(join(prep, policy.release_manifest), JSON.stringify({ version, tag: `v${version}`, sourceCommit: commit, distDir: join(prep, policy.cli_dir), publicRepo: 'fixture/release' }));
        writeFileSync(join(root, 'cut.sha'), commit);
        for (const command of ['sign', 'notarize']) {
          const path = join(root, command);
          writeFileSync(path, `#!/bin/sh\necho ${command} >> "$FIXTURE_EVENTS"\n[ "$FIXTURE_REFUSE" != ${command} ]\n`);
          chmodSync(path, 0o700);
        }
        const starts: string[] = [];
        let attempts = 0;
        let stopAt = 0;
        const deps: ExecDeps = {
          stateRoot: root, now: () => now, mode: () => 'live', planOptions: opts,
          healPolicy: { deadPid: { maxRetries: 0 }, network: { maxRetries: 0, waitMin: 1, giveUpAfterMin: 1, patterns: [], tailBytes: 8192 }, neverRetry: [] },
          probes: { now: () => now, readJson: () => null, readLines: () => [], mtimeMs: () => null, watch: async () => null, cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
          detect: async () => null, alive: () => false, post: () => 'fixture-mail', networkUp: () => true,
          incident: async () => true,
          start: (step, _cmd, log, rc) => {
            starts.push(step.id);
            const failed = step.id === 'prepare' && ++attempts === 1;
            if (step.id === 'desktop-build') {
              const child = spawnSync(process.execPath, [fileURLToPath(new URL('./healed-release-desktop-fixture.ts', import.meta.url)), root, join(root, 'release-graph', version, 'logs', 'desktop-build.receipt.json'), refuse ? 'sign' : ''], { encoding: 'utf8' });
              writeFileSync(log, `${child.stdout ?? ''}${child.stderr ?? ''}${child.error ?? ''}`);
              writeFileSync(rc, String(child.status ?? 1));
            } else {
              if (step.id === 'publish') writeFileSync(join(root, 'commands.log'), 'publish\n', { flag: 'a' });
              writeFileSync(log, failed ? stderr : 'completed');
              writeFileSync(rc, failed ? '1' : '0');
            }
            return 12345;
          },
        };
        for (let i = 0; i < 12; i++) {
          await tickRelease(version, deps);
          if (loadRun(root, version)?.hardStop && !stopAt) stopAt = now.getTime();
          now = new Date(now.getTime() + 30_000);
        }
        now = new Date(clock.publishAt);
        for (let i = 0; i < 4; i++) await tickRelease(version, deps);
        const final = loadRun(root, version);
        const commandLog = join(root, 'commands.log');
        const commands = existsSync(commandLog) ? readFileSync(commandLog, 'utf8').trim().split('\n') : [];
        const ledger = readLedger(root, version);
        const heal = ledger.filter(row => row.kind === 'supervisor-heal');
        const resumed = ledger.find(row => row.kind === 'resumed');
        const expectedCause = stderr.startsWith('dirty') ? 'dirty-rail' : 'version-conflict';
        const expectedRecipe = stderr.startsWith('dirty') ? 'rail-install-preserve-dirty-patch' : 'smart-merge-version-pr';
        const expectedCommands = refuse ? ['sign'] : ['sign', 'notarize', 'publish'];
        if (!stopAt || heal.length !== 1 || heal[0]?.cause !== expectedCause || heal[0]?.recipe !== expectedRecipe || Date.parse(String(heal[0]?.at)) !== stopAt + 30_000 || !resumed || (resumed.markedDone as string[]).length !== 0 || starts.filter(id => id === 'prepare').length !== 2 || starts.filter(id => id === 'desktop-build').length !== 1 || JSON.stringify(commands) !== JSON.stringify(expectedCommands) || (refuse ? final?.steps['desktop-build']?.status !== 'failed' || final?.steps.publish?.status === 'done' : final?.steps['desktop-build']?.status !== 'done' || final?.steps.publish?.status !== 'done')) {
          gateFailures.push(`${stderr} (${refuse ? 'signing refusal' : 'success'}): expected 1-tick ${expectedRecipe}, two prepare starts, one build, commands ${JSON.stringify(expectedCommands)}, ${refuse ? 'failed build and no publish' : 'build and publish done'}, no resume marks; observed stop=${stopAt} heal=${JSON.stringify(heal)} resume=${JSON.stringify(resumed)} starts=${JSON.stringify(starts)} commands=${JSON.stringify(commands)} desktop-build=${final?.steps['desktop-build']?.status} publish=${final?.steps.publish?.status}`);
        }
      }
      if (gateFailures.length) return simWorldFailure(gateFailures.join('\n'), gateFailures.join('\n'));
      return { ok: true };
    },
  },
];
