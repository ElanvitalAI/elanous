// CASE-NAMES-ITS-SUSPECT — real failure-inbox case path with fake fleet evidence.
// CASE-NAMES-ITS-SUSPECT — a mass case names the landing or the installation after which it began
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nameAndOpenMassCase, type MassCaseEvidence } from '../../../kit/failure-inbox/case-suspect.js';
import { cellBody, failures, recordFleetOutcome, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { gitAt } from '../../../land-graph/landed-local.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// CASE-NAMES-ITS-SUSPECT — A mass case names the landing or the installation after which it began

function writeRailInstall(root: string, id: string, host: string, target: string, atIso: string): void {
  const file = join(root, 'stage-ledger', 'rail.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  const req = { stage: 'rail', id, phase: 'request', at: atIso, path: 'install', actor: 'OP', reason: 'deploy', subject: host, meta: { kind: 'install', host, target } };
  const res = { stage: 'rail', id, phase: 'result', at: atIso, path: 'install', actor: 'OP', reason: 'deploy', subject: host, outcome: 'done', meta: { kind: 'install', host, target, rc: 0 } };
  writeFileSync(file, JSON.stringify(req) + '\n' + JSON.stringify(res) + '\n', { flag: 'a' });
}

const intakeScenes: readonly SimWorldScenario[] = [
  {
    id: 'CASE-NAMES-ITS-SUSPECT',
    title: 'A mass case names the landing or the installation after which it began',
    async run(ctx) {
      const now = Date.parse('2026-12-27T12:00:00Z');
      const twoHoursBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString();
      const tenHoursBefore = new Date(now - 10 * 60 * 60 * 1000).toISOString();

      // C1: A case whose words were added by a landing two hours before its first failure names that pull request
      const rootC1 = mkdtempSync(join(ctx.universeRoot, 'c1-landing-'));
      const repoC1 = mkdtempSync(join(ctx.universeRoot, 'repo-c1-'));
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: 'fleet', GIT_AUTHOR_EMAIL: 'fleet@local',
        GIT_COMMITTER_NAME: 'fleet', GIT_COMMITTER_EMAIL: 'fleet@local',
        GIT_AUTHOR_DATE: twoHoursBefore, GIT_COMMITTER_DATE: twoHoursBefore,
      };
      execFileSync('git', ['init'], { cwd: repoC1, env: gitEnv });
      writeFileSync(join(repoC1, 'feature.ts'), "export const err = 'landing introduced failure words';\n");
      execFileSync('git', ['add', 'feature.ts'], { cwd: repoC1, env: gitEnv });
      execFileSync('git', ['commit', '-m', 'Add feature (#51234)'], { cwd: repoC1, env: gitEnv });
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('landing introduced failure words', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor',
          signature: 'fleet:landing-introduced:S7:capsule',
          fleetTotal: 400, fleetServer: `server-${i % 4}`,
        }, rootC1, now, `harvest-c1/goal-${i}`, { git: gitAt(repoC1) });
      }
      const rowC1 = failures(rootC1)[0];
      assert.equal(rowC1?.status, 'mass');
      assert.equal(rowC1?.suspect, 'PR #51234');
      assert.ok(cellBody(rowC1!).includes('Suspect: PR #51234'), cellBody(rowC1!));
      const storeC1 = openMsgStore(join(rootC1, 'msg', 'messages.db'));
      const lettersC1 = storeC1.listByRecipient('RUN-DOCTOR', 0, 10, { includeAcked: true });
      storeC1.close();
      assert.equal(lettersC1.length, 1);
      assert.ok(lettersC1[0]?.body.includes('Suspect: PR #51234.'), lettersC1[0]?.body);

      // C2: A case seen only on servers with a newer build names that build
      const rootC2 = mkdtempSync(join(ctx.universeRoot, 'c2-build-'));
      writeRailInstall(rootC2, 'rail-1', 'server-old', 'versions/0.4.30-dev.111111111111', tenHoursBefore);
      writeRailInstall(rootC2, 'rail-2', 'server-new-1', 'versions/0.4.30-dev.222222222222', twoHoursBefore);
      writeRailInstall(rootC2, 'rail-3', 'server-new-2', 'versions/0.4.30-dev.222222222222', twoHoursBefore);
      const emptyGit = () => ({ status: 0, stdout: '' });
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('newer build only failure', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor',
          signature: 'fleet:newer-build-only:S7:capsule',
          fleetTotal: 400, fleetServer: i % 2 === 0 ? 'server-new-1' : 'server-new-2',
        }, rootC2, now, `harvest-c2/goal-${i}`, { git: emptyGit });
      }
      const rowC2 = failures(rootC2)[0];
      assert.equal(rowC2?.status, 'mass');
      assert.equal(rowC2?.suspect, 'build 222222222222');
      const storeC2 = openMsgStore(join(rootC2, 'msg', 'messages.db'));
      const lettersC2 = storeC2.listByRecipient('RUN-DOCTOR', 0, 10, { includeAcked: true });
      storeC2.close();
      assert.equal(lettersC2.length, 1);
      assert.ok(lettersC2[0]?.body.includes('Suspect: build 222222222222.'), lettersC2[0]?.body);

      // C3: A case with neither says «no suspect» and is not delayed by the search
      const rootC3 = mkdtempSync(join(ctx.universeRoot, 'c3-none-'));
      writeRailInstall(rootC3, 'rail-1', 'server-old', 'versions/0.4.30-dev.111111111111', tenHoursBefore);
      writeRailInstall(rootC3, 'rail-2', 'server-new-1', 'versions/0.4.30-dev.222222222222', twoHoursBefore);
      const t0 = Date.now();
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('neither landing nor build failure', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor',
          signature: 'fleet:neither:S7:capsule',
          fleetTotal: 400, fleetServer: i % 2 === 0 ? 'server-old' : 'server-new-1',
        }, rootC3, now, `harvest-c3/goal-${i}`, { git: emptyGit });
      }
      const elapsedC3 = Date.now() - t0;
      const rowC3 = failures(rootC3)[0];
      assert.equal(rowC3?.status, 'mass');
      assert.equal(rowC3?.suspect, 'no suspect');
      assert.ok(elapsedC3 < 5000, `C3 should not be delayed: ${elapsedC3}ms`);
      const storeC3 = openMsgStore(join(rootC3, 'msg', 'messages.db'));
      const lettersC3 = storeC3.listByRecipient('RUN-DOCTOR', 0, 10, { includeAcked: true });
      storeC3.close();
      assert.equal(lettersC3.length, 1);
      assert.ok(lettersC3[0]?.body.includes('Suspect: no suspect.'), lettersC3[0]?.body);

      // E1: A search that runs out of time leaves the case open and whole
      const rootE1 = mkdtempSync(join(ctx.universeRoot, 'e1-timeout-'));
      const timedOutGit = () => ({ status: null, stdout: '', error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
      for (let i = 0; i < 200; i++) {
        recordFleetOutcome('timed out suspect search', {
          kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor',
          signature: 'fleet:timeout:S7:capsule',
          fleetTotal: 400, fleetServer: 'server-1',
        }, rootE1, now, `harvest-e1/goal-${i}`, { git: timedOutGit, timeoutMs: 10 });
      }
      const rowE1 = failures(rootE1)[0];
      assert.equal(rowE1?.status, 'mass');
      assert.equal(rowE1?.closed, undefined);
      assert.equal(rowE1?.count, 200);
      assert.equal(rowE1?.fleetSources?.length, 200);
      assert.equal(rowE1?.suspect, undefined);
      const storeE1 = openMsgStore(join(rootE1, 'msg', 'messages.db'));
      const lettersE1 = storeE1.listByRecipient('RUN-DOCTOR', 0, 10, { includeAcked: true });
      storeE1.close();
      assert.equal(lettersE1.length, 1);

      ctx.recorder.event('case.suspect', {
        c1: rowC1?.suspect,
        c2: rowC2?.suspect,
        c3: rowC3?.suspect,
        e1Status: rowE1?.status,
        e1Count: rowE1?.count,
      });
      return { ok: true };
    },
  },
];

// CASE-NAMES-ITS-SUSPECT — a mass case names the landing or the installation after which it began
const FIRST = '2026-12-27T12:00:00.000Z';
const base = (root: string): MassCaseEvidence => ({
  words: ['checkout', 'timeout'], firstFailureAt: FIRST,
  servers: [{ host: 'sim-one', build: '0.4.30' }, { host: 'sim-two', build: '0.4.30' }],
  knownGoodBuild: '0.4.29',
});

const firstFailureAt = Date.parse('2026-12-27T10:00:00Z');
const now = Date.parse('2026-12-27T12:00:00Z');

function git(cwd: string, args: string[], dateIso?: string) {
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      ...(dateIso ? { GIT_AUTHOR_DATE: dateIso, GIT_COMMITTER_DATE: dateIso } : {}),
    },
    stdio: 'ignore',
  });
}

function feedMass(root: string, line: string, servers: string[], prefix: string, observedAt = firstFailureAt) {
  for (let i = 0; i < 200; i++) {
    const server = servers[i % servers.length]!;
    recordFleetOutcome(line, {
      kind: 'other',
      ref: 'fleet:outcome',
      by: 'fleet-conductor',
      signature: `fleet:${prefix}:${line}`,
      evidence: `${prefix}-${i} ${server}`,
      observedAt,
      fleetTotal: 400,
      fleetServer: server,
    }, root, now, `${prefix}/${server}/goal-${i}`);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...intakeScenes,
  {
    id: 'CASE-NAMES-ITS-SUSPECT',
    title: 'A mass case names the landing or installation after which it began',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'case-names'); mkdirSync(root, { recursive: true });
      try {
        const landing = await nameAndOpenMassCase(root, base(root), {
          landings: async () => [{ pr: 731, landedAt: '2026-12-27T10:00:00.000Z', wordsAdded: ['checkout', 'timeout'] }],
          installations: async () => [],
        }, 1000, new Date(FIRST));
        // C1: independent literal check of the visible case name and suspect.
        if (landing.name !== 'PR #731' || landing.suspect !== 'PR #731') return simWorldFailure('C1 expected PR #731 suspect', JSON.stringify(landing));
        ctx.recorder.event('case.name.landing', { name: landing.name, suspect: landing.suspect });

      const installed = await nameAndOpenMassCase(root, { ...base(root), firstFailureAt: '2026-12-27T13:00:00.000Z' }, {
        landings: async () => [],
        installations: async () => [{ host: 'sim-one', build: '0.4.30' }, { host: 'sim-two', build: '0.4.30' }],
      }, 1000, new Date('2026-12-27T13:00:00.000Z'));
      // C2: independent literal check of the newer installed build.
      if (installed.name !== '0.4.30' || installed.suspect !== '0.4.30') return simWorldFailure('C2 expected build 0.4.30 suspect', JSON.stringify(installed));
      ctx.recorder.event('case.name.install', { name: installed.name, suspect: installed.suspect });

      const noMatch = await nameAndOpenMassCase(root, { ...base(root), firstFailureAt: '2026-12-27T14:00:00.000Z' }, {
        landings: async () => [], installations: async () => [],
      }, 1000, new Date('2026-12-27T14:00:00.000Z'));
      // C3: no match is literal and does not wait for another search.
      if (noMatch.name !== 'no suspect' || noMatch.suspect !== null || noMatch.searchStatus !== 'complete') return simWorldFailure('C3 expected immediate no suspect', JSON.stringify(noMatch));
      ctx.recorder.event('case.name.none', { name: noMatch.name, searchStatus: noMatch.searchStatus });

      const timedOut = await nameAndOpenMassCase(root, { ...base(root), firstFailureAt: '2026-12-27T15:00:00.000Z' }, {
        landings: () => new Promise(resolve => setTimeout(() => resolve([]), 100)), installations: async () => [], // wait: a source slower than the limit
      }, 5, new Date('2026-12-27T15:00:00.000Z'));
      // E1: timeout is unknown and leaves the case open; it is never an apparent success.
      if (timedOut.searchStatus !== 'timed-out' || timedOut.name !== 'unknown' || timedOut.case?.state !== 'detected') return simWorldFailure('E1 expected open unknown timeout', JSON.stringify(timedOut));
      ctx.recorder.event('case.name.timeout', { name: timedOut.name, state: timedOut.case?.state });
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
  },
  ...intakeScenes,
  {
    id: 'CASE-NAMES-ITS-SUSPECT',
    title: 'a mass case names the landing or the installation after which it began',
    async run(ctx) {
      // C1: landing 2 hours before first failure that added the failure's words names its PR
      const repoDir = mkdtempSync(join(ctx.universeRoot, 'repo-'));
      git(repoDir, ['init']);
      git(repoDir, ['config', 'user.email', 'sim@elanous.local']);
      git(repoDir, ['config', 'user.name', 'SimKit']);
      writeFileSync(join(repoDir, 'worker.ts'), 'export const msg = "ok";\n');
      git(repoDir, ['add', 'worker.ts']);
      git(repoDir, ['commit', '-m', 'chore: base (#54320)'], '2026-12-27T07:00:00Z');

      writeFileSync(join(repoDir, 'worker.ts'), 'export const msg = "suspect-token-alpha timeout";\n');
      git(repoDir, ['add', 'worker.ts']);
      git(repoDir, ['commit', '-m', 'feat: add alpha timeout (#54321)'], '2026-12-27T08:00:00Z');

      writeFileSync(join(repoDir, 'other.ts'), 'export const other = true;\n');
      git(repoDir, ['add', 'other.ts']);
      git(repoDir, ['commit', '-m', 'fix: unrelated (#54322)'], '2026-12-27T09:00:00Z');

      const root1 = mkdtempSync(join(ctx.universeRoot, 'c1-'));
      feedMass(root1, 'suspect-token-alpha timeout', ['srv-a', 'srv-b'], 'c1');
      await sweepFailures(root1, now, { repoDir });
      const row1 = failures(root1)[0];
      if (!row1 || row1.suspect !== 'PR #54321') {
        return simWorldFailure('C1: suspect is PR #54321', `got ${JSON.stringify(row1?.suspect)}`);
      }
      assert.ok(cellBody(row1).includes('Suspect: PR #54321'));

      // C2: case seen only on servers with a newer build names that build
      const root2 = mkdtempSync(join(ctx.universeRoot, 'c2-'));
      mkdirSync(root2, { recursive: true });
      writeFileSync(join(root2, 'server-builds.json'), JSON.stringify([
        { server: 'srv-old-1', build: 'build-20261226', order: 1 },
        { server: 'srv-old-2', build: 'build-20261226', order: 1 },
        { server: 'srv-new-1', build: 'build-20261227', order: 2 },
        { server: 'srv-new-2', build: 'build-20261227', order: 2 },
      ]));
      feedMass(root2, 'newer-build-only-crash', ['srv-new-1', 'srv-new-2'], 'c2');
      await sweepFailures(root2, now);
      const row2 = failures(root2)[0];
      if (!row2 || row2.suspect !== 'build build-20261227') {
        return simWorldFailure('C2: suspect is build build-20261227', `got ${JSON.stringify(row2?.suspect)}`);
      }
      assert.ok(cellBody(row2).includes('Suspect: build build-20261227'));

      // C3: case with neither says "no suspect" and is not delayed by the search
      const root3 = mkdtempSync(join(ctx.universeRoot, 'c3-'));
      mkdirSync(root3, { recursive: true });
      writeFileSync(join(root3, 'server-builds.json'), JSON.stringify([
        { server: 'srv-old-1', build: 'build-20261226', order: 1 },
        { server: 'srv-new-1', build: 'build-20261227', order: 2 },
      ]));
      feedMass(root3, 'unmatched-cross-build-fault', ['srv-old-1', 'srv-new-1'], 'c3');
      const t0 = performance.now();
      await sweepFailures(root3, now, { repoDir });
      const elapsedMs = performance.now() - t0;
      const row3 = failures(root3)[0];
      if (!row3 || row3.suspect !== 'no suspect' || row3.status !== 'routed') {
        return simWorldFailure('C3: suspect is no suspect and routed', `got suspect=${row3?.suspect} status=${row3?.status}`);
      }
      if (elapsedMs > 2000) {
        return simWorldFailure('C3: not delayed by search', `took ${elapsedMs}ms`);
      }
      assert.ok(cellBody(row3).includes('Suspect: no suspect'));

      // E1: search that runs out of time leaves the case open and whole
      const root4 = mkdtempSync(join(ctx.universeRoot, 'e1-'));
      feedMass(root4, 'timeout-leaves-open-and-whole', ['srv-a'], 'e1');
      await sweepFailures(root4, now, {
        landings: () => new Promise(() => {}),
        suspectTimeoutMs: 25,
      });
      const row4 = failures(root4)[0];
      if (!row4 || row4.closed !== undefined || row4.suspect !== undefined || row4.count !== 200 || row4.mass !== 'count') {
        return simWorldFailure('E1: open and whole after timeout', JSON.stringify(row4));
      }

      ctx.recorder.event('case.suspect', {
        c1: row1.suspect,
        c2: row2.suspect,
        c3: row3.suspect,
        e1Open: row4.closed === undefined,
      });
      return { ok: true };
  },
}];
