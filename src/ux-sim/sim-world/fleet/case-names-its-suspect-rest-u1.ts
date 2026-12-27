// CASE-NAMES-ITS-SUSPECT-REST-U1 — U1: mass case names landing or installation with two seeds
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { nameAndOpenMassCase } from '../../../kit/failure-inbox/case-suspect.js';
import { cellBody, failures, recordFleetOutcome } from '../../../kit/failure-inbox/index.js';
import { gitAt } from '../../../land-graph/landed-local.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function writeRailInstall(root: string, id: string, host: string, target: string, atIso: string): void {
  const file = join(root, 'stage-ledger', 'rail.jsonl');
  mkdirSync(dirname(file), { recursive: true });
  const req = { stage: 'rail', id, phase: 'request', at: atIso, path: 'install', actor: 'OP', reason: 'deploy', subject: host, meta: { kind: 'install', host, target } };
  const res = { stage: 'rail', id, phase: 'result', at: atIso, path: 'install', actor: 'OP', reason: 'deploy', subject: host, outcome: 'done', meta: { kind: 'install', host, target, rc: 0 } };
  writeFileSync(file, JSON.stringify(req) + '\n' + JSON.stringify(res) + '\n', { flag: 'a' });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-NAMES-ITS-SUSPECT-REST-U1',
    title: 'U1: CASE-NAMES-ITS-SUSPECT mass case names landing or installation with two seeds',
    async run(ctx) {
      const seed = Number(ctx.seed ?? 1);
      const prNumber = seed === 2 ? 61235 : 61234;
      const expectedPr = seed === 2 ? 'PR #61235' : 'PR #61234';
      const newBuildStamp = seed === 2 ? '333333333333' : '222222222222';
      const expectedBuild = seed === 2 ? 'build 333333333333' : 'build 222222222222';
      const serverName = seed === 2 ? 'srv-beta-2' : 'srv-alpha-1';

      const now = Date.parse('2026-12-27T12:00:00.000Z');
      const twoHoursBefore = new Date(now - 2 * 60 * 60 * 1000).toISOString();
      const tenHoursBefore = new Date(now - 10 * 60 * 60 * 1000).toISOString();

      // C1 (landing): mass case names the landing PR added 2h before first failure
      const rootLanding = mkdtempSync(join(ctx.universeRoot, `u1-landing-s${seed}-`));
      const repoLanding = mkdtempSync(join(ctx.universeRoot, `u1-repo-s${seed}-`));
      try {
        const gitEnv = {
          ...process.env,
          GIT_AUTHOR_NAME: 'fleet',
          GIT_AUTHOR_EMAIL: 'fleet@local',
          GIT_COMMITTER_NAME: 'fleet',
          GIT_COMMITTER_EMAIL: 'fleet@local',
          GIT_AUTHOR_DATE: twoHoursBefore,
          GIT_COMMITTER_DATE: twoHoursBefore,
        };
        execFileSync('git', ['init'], { cwd: repoLanding, env: gitEnv, stdio: 'ignore' });
        writeFileSync(join(repoLanding, 'feature.ts'), `export const err = 'u1 landing failure seed${seed}';\n`);
        execFileSync('git', ['add', 'feature.ts'], { cwd: repoLanding, env: gitEnv, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', `Add u1 feature (#${prNumber})`], { cwd: repoLanding, env: gitEnv, stdio: 'ignore' });

        for (let i = 0; i < 200; i++) {
          recordFleetOutcome(`u1 landing failure seed${seed}`, {
            kind: 'other',
            ref: 'fleet:outcome',
            by: 'fleet-conductor',
            signature: `fleet:u1-landing-s${seed}:S7:capsule`,
            fleetTotal: 400,
            fleetServer: serverName,
          }, rootLanding, now, `harvest-u1-landing/goal-${i}`, { git: gitAt(repoLanding) });
        }

        const rowLanding = failures(rootLanding)[0];
        if (!rowLanding || rowLanding.status !== 'mass' || rowLanding.suspect !== expectedPr) {
          return simWorldFailure(
            `C1 landing suspect is ${expectedPr}`,
            `got status=${rowLanding?.status} suspect=${rowLanding?.suspect}`,
          );
        }
        assert.ok(cellBody(rowLanding).includes(`Suspect: ${expectedPr}`), cellBody(rowLanding));

        // C2 (installation): mass case seen only on servers with a newer installed build names that build
        const rootInstall = mkdtempSync(join(ctx.universeRoot, `u1-install-s${seed}-`));
        try {
          writeRailInstall(rootInstall, 'rail-old', 'srv-old', 'versions/0.4.30-dev.111111111111', tenHoursBefore);
          writeRailInstall(rootInstall, 'rail-new', serverName, `versions/0.4.30-dev.${newBuildStamp}`, twoHoursBefore);
          const emptyGit = () => ({ status: 0, stdout: '' });
          for (let i = 0; i < 200; i++) {
            recordFleetOutcome(`u1 install failure seed${seed}`, {
              kind: 'other',
              ref: 'fleet:outcome',
              by: 'fleet-conductor',
              signature: `fleet:u1-install-s${seed}:S7:capsule`,
              fleetTotal: 400,
              fleetServer: serverName,
            }, rootInstall, now, `harvest-u1-install/goal-${i}`, { git: emptyGit });
          }

          const rowInstall = failures(rootInstall)[0];
          if (!rowInstall || rowInstall.status !== 'mass' || rowInstall.suspect !== expectedBuild) {
            return simWorldFailure(
              `C1 installation suspect is ${expectedBuild}`,
              `got status=${rowInstall?.status} suspect=${rowInstall?.suspect}`,
            );
          }
          assert.ok(cellBody(rowInstall).includes(`Suspect: ${expectedBuild}`), cellBody(rowInstall));

          // E1: case-suspect ledger path stays pinned (landing, newer build, and timed-out search stays open)
          const ledgerRoot = mkdtempSync(join(ctx.universeRoot, `u1-ledger-s${seed}-`));
          try {
            const landingCase = await nameAndOpenMassCase(
              ledgerRoot,
              {
                words: ['checkout', `seed${seed}`],
                firstFailureAt: '2026-12-27T12:00:00.000Z',
                servers: [{ host: serverName, build: '0.4.30' }],
              },
              {
                landings: async () => [{ pr: prNumber, landedAt: '2026-12-27T10:00:00.000Z', wordsAdded: ['checkout', `seed${seed}`] }],
                installations: async () => [],
              },
            );
            assert.equal(landingCase.name, expectedPr);
            assert.equal(landingCase.suspect, expectedPr);

            const timedOutCase = await nameAndOpenMassCase(
              ledgerRoot,
              {
                words: ['checkout', `seed${seed}`],
                firstFailureAt: '2026-12-27T13:00:00.000Z',
                servers: [{ host: serverName, build: '0.4.30' }],
              },
              {
                landings: () => new Promise(resolve => setTimeout(() => resolve([]), 500)),
                installations: async () => [],
              },
              10,
            );
            assert.equal(timedOutCase.name, 'unknown');
            assert.equal(timedOutCase.searchStatus, 'timed-out');
            assert.equal(timedOutCase.caseOpen, true);
            const openCases = readCases(ledgerRoot, 'failure-inbox');
            assert.equal(openCases.length, 2);
            assert.equal(openCases[1]?.state, 'detected');
          } finally {
            rmSync(ledgerRoot, { recursive: true, force: true });
          }

          ctx.recorder.event('case.suspect.u1', {
            seed,
            landingSuspect: rowLanding.suspect,
            installSuspect: rowInstall.suspect,
          });
          return { ok: true };
        } finally {
          rmSync(rootInstall, { recursive: true, force: true });
        }
      } finally {
        rmSync(rootLanding, { recursive: true, force: true });
        rmSync(repoLanding, { recursive: true, force: true });
      }
    },
  },
];
