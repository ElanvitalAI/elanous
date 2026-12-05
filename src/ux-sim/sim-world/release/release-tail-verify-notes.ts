// RELEASE-TAIL-VERIFY-NOTES — Literal done-when scene for release verify:
// Tests both #41966's rail-actor avoidance path (ELANOUS_ACTOR=RELEASE-VERIFY attached to self-update -> rc=0)
// and the literal done-when predicate (injecting self-update rc=2 + pagesHost=local docs rc=0 -> verify rc=0 + both rationales logged),
// which fails on main because verifyRelease requires update.status === 0 and returns rc=1 when self-update returns rc=2.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { verifyRelease, type Runner } from '../../../cli/release-cli.js';
import { runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { liveRailDoor } from '../../../kit/stage-ledger/rail-live.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';

const VERSION = '0.4.5';
const COMMIT_SHA = 'a'.repeat(40);
const NOTES_URL = 'https://docs.elanous.ai/releases/0-4-5/';
const EXPECTED_DEFERRED_DETAIL = 'docs rc=0 (local) · 원본 미착지(release/public/docs/releases/0.4.5.md · website/pages.json)';

function makeRunner(opts: {
  notesCurlResult: { status: number; stdout: string; stderr: string };
  selfUpdate?:
    | { mode: 'actor-gated' }
    | { mode: 'fixed'; status: number; stdout: string; stderr?: string };
  onCaptureEnv?: (kind: 'base' | 'self-update', env: NodeJS.ProcessEnv | undefined) => void;
}): Runner {
  let lastNonce = '';
  return (command, args, _cwd, runOpts) => {
    if (command === 'curl') {
      if (args.includes('-w')) return opts.notesCurlResult;
      return { status: 0, stdout: 'installer-script', stderr: '' };
    }
    if (args[0] === '--version') {
      opts.onCaptureEnv?.('base', runOpts?.env);
      return { status: 0, stdout: `${VERSION} 261203_1200 ${COMMIT_SHA}`, stderr: '' };
    }
    if (args[0] === 'self-update') {
      opts.onCaptureEnv?.('self-update', runOpts?.env);
      if (opts.selfUpdate?.mode === 'fixed') {
        return {
          status: opts.selfUpdate.status,
          stdout: opts.selfUpdate.stdout,
          stderr: opts.selfUpdate.stderr ?? '',
        };
      }
      const hasActor = Boolean(runOpts?.env?.ELANOUS_ACTOR?.trim()) && Boolean(runOpts?.env?.ELANOUS_WHY?.trim());
      if (!hasActor) {
        return {
          status: 2,
          stdout: JSON.stringify({
            exitCode: 2,
            installedVersion: null,
            decision: null,
            restarted: false,
            reason: 'rail ledger refused: missing ELANOUS_ACTOR',
          }),
          stderr: '',
        };
      }
      return {
        status: 0,
        stdout: JSON.stringify({ exitCode: 0, installedVersion: VERSION, reason: 'up to date' }),
        stderr: '',
      };
    }
    if (String(args[0]).endsWith('/nexus-first-run.ts')) {
      return {
        status: 0,
        stdout: JSON.stringify({
          ok: true,
          versionLine: `${VERSION} ${COMMIT_SHA}`,
          health: 200,
          healthOk: true,
          app: 200,
          testUniverse: true,
          pid: 12345,
          ownPidStopped: true,
          forcedKill: false,
          exitCode: 0,
        }),
        stderr: '',
      };
    }
    if (args[0] === 'nexus' && args[1] === '--status') {
      return { status: 0, stdout: '  status    not running\n', stderr: '' };
    }
    if (args[0] === 'memory' && args[1] === 'add') {
      lastNonce = String(args[3]).replace('release-verify-', '');
      return { status: 0, stdout: 'saved', stderr: '' };
    }
    if (args[0] === 'memory' && args[1] === 'search') {
      return { status: 0, stdout: `match release-verify-${lastNonce}`, stderr: '' };
    }
    if (args[0] === 'logs') {
      return { status: 0, stdout: `{"_meta":{}}\n{"id":2,"ts_ms":${Date.now()}}\n`, stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-TAIL-VERIFY-NOTES',
    title: 'Release verify passes post-publish with rail-actor self-update and local docs-result fallback, and fails closed when docs fails',
    async run(ctx) {
      const savedEnv = {
        ELANOUS_ACTOR: process.env.ELANOUS_ACTOR,
        ELANOUS_TRACK: process.env.ELANOUS_TRACK,
        ELANOUS_SEAT: process.env.ELANOUS_SEAT,
      };
      delete process.env.ELANOUS_ACTOR;
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_SEAT;

      try {
        const home = join(ctx.universeRoot, 'release-home');
        const railStateRoot = join(ctx.universeRoot, 'rail-state');
        const seatState = join(ctx.universeRoot, 'seat-state');
        mkdirSync(home, { recursive: true });
        mkdirSync(railStateRoot, { recursive: true });
        mkdirSync(seatState, { recursive: true });

        // 1. Release-graph DAG wiring with pagesHost=local
        const steps = releaseSteps(
          VERSION,
          { rehearsalAt: '2026-12-03T00:00:00Z', cutAt: '2026-12-03T01:00:00Z', publishAt: '2026-12-03T02:00:00Z' },
          { notesFile: join(home, 'notes.md'), prepDir: join(home, 'prep') },
          { pagesHost: 'local', pregateHosts: ['sim-pregate-host'], seatState },
        );
        const docsStep = steps.find((s) => s.id === 'docs');
        const verifyStep = steps.find((s) => s.id === 'verify');
        const expectedDocsResultPath = join(home, 'docs-result.json');
        const graphWiringOk =
          Boolean(docsStep?.cmd?.includes('deploy-pages.ts --yes')) &&
          !Boolean(docsStep?.cmd?.includes('--remote')) &&
          Boolean(docsStep?.cmd?.includes('docs-result.json')) &&
          Boolean(verifyStep?.needs.includes('publish')) &&
          Boolean(verifyStep?.needs.includes('docs')) &&
          (Boolean(verifyStep?.cmd?.includes(`--docs-result ${expectedDocsResultPath}`)) ||
            Boolean(verifyStep?.cmd?.includes(`--docs-result '${expectedDocsResultPath}'`)));

        ctx.recorder.event('release-graph.local-docs-wiring', {
          ok: graphWiringOk,
          verifyNeeds: verifyStep?.needs ?? [],
          docsHasRemoteFlag: Boolean(docsStep?.cmd?.includes('--remote')),
        });
        if (!graphWiringOk) {
          return { ok: false, diff: 'releaseSteps local docs/verify DAG wiring mismatch', reason: 'graph wiring failed' };
        }

        // 2. Immediate post-publish verify: HTTP 404 + pagesHost=local docs rc=0 -> ok=true (rc=0) + both rationales logged
        const localDocsOkPath = join(home, 'docs-result.json');
        writeFileSync(
          localDocsOkPath,
          JSON.stringify({
            version: VERSION,
            pagesHost: 'local',
            rc: 0,
            notesSourcePresent: false,
            pagesRegistered: false,
          }),
        );

        let capturedBaseEnv: NodeJS.ProcessEnv | undefined;
        let capturedSelfUpdateEnv: NodeJS.ProcessEnv | undefined;
        const postPublishLogs: string[] = [];
        const postPublishResult = await verifyRelease(
          { version: VERSION, docsResultPath: localDocsOkPath, log: (line) => postPublishLogs.push(line) },
          makeRunner({
            notesCurlResult: { status: 0, stdout: '404', stderr: '' },
            onCaptureEnv: (kind, env) => {
              if (kind === 'base') capturedBaseEnv = env;
              else capturedSelfUpdateEnv = env;
            },
          }),
        );

        // 3. Real self-update rail door: without actor (base first-run env) -> rc=2 refusal; with verifySelfUpdateEnv -> accepted (rc=0)
        const refusedUpdate = await runUpdateThroughRailLedger(
          { json: true },
          {
            ledger: {
              stateRoot: railStateRoot,
              host: 'sim-cloud-host',
              terminal: { tty: false, user: null },
              env: (capturedBaseEnv ?? {}) as Record<string, string | undefined>,
            },
            checkout: { out: { log: () => {}, error: () => {} } },
          },
        );
        const railDoorWithActor = await liveRailDoor(
          { kind: 'self-update', door: 'self-update', target: VERSION },
          async () => ({ value: { exitCode: 0 }, rc: 0, target: VERSION, detail: 'verify self-update ok' }),
          {
            stateRoot: railStateRoot,
            host: 'sim-cloud-host',
            terminal: { tty: false, user: null },
            env: (capturedSelfUpdateEnv ?? {}) as Record<string, string | undefined>,
          },
        );
        const railLedgerPath = join(railStateRoot, 'stage-ledger', 'rail.jsonl');
        const railLedgerText = existsSync(railLedgerPath) ? readFileSync(railLedgerPath, 'utf8') : '';

        const actorCheckOk =
          refusedUpdate.exitCode === 2 &&
          refusedUpdate.reason.includes('rail ledger refused') &&
          capturedBaseEnv?.ELANOUS_ACTOR === undefined &&
          capturedBaseEnv?.ELANOUS_STATE_DIR === undefined &&
          capturedSelfUpdateEnv?.ELANOUS_ACTOR === 'RELEASE-VERIFY' &&
          capturedSelfUpdateEnv?.ELANOUS_WHY === `release verify ${VERSION}` &&
          capturedSelfUpdateEnv?.ELANOUS_STATE_DIR === undefined &&
          !railDoorWithActor.refused &&
          railLedgerText.includes('"actor":"RELEASE-VERIFY"');

        ctx.recorder.event('self-update.rail-actor', {
          ok: actorCheckOk,
          unactoredExitCode: refusedUpdate.exitCode,
          verifyActor: capturedSelfUpdateEnv?.ELANOUS_ACTOR ?? null,
          verifyWhy: capturedSelfUpdateEnv?.ELANOUS_WHY ?? null,
          railRefusedWithActor: railDoorWithActor.refused,
        });
        if (!actorCheckOk) {
          return {
            ok: false,
            diff: `rail actor check failed (unactored=${refusedUpdate.exitCode}, refused=${railDoorWithActor.refused})`,
            reason: 'self-update rail actor check failed',
          };
        }

        const postPublishLogJoined = postPublishLogs.join('\n');
        const postPublishOk =
          postPublishResult.ok === true &&
          postPublishResult.steps?.selfUpdate === 0 &&
          postPublishResult.notesPage === 'deferred' &&
          postPublishResult.notesDetail === EXPECTED_DEFERRED_DETAIL &&
          postPublishLogJoined.includes('self-update rc=0') &&
          postPublishLogJoined.includes(`보류(${EXPECTED_DEFERRED_DETAIL}) — ${NOTES_URL}`);

        ctx.recorder.event('verify.post-publish-local-docs', {
          ok: postPublishOk,
          verifyRc: postPublishResult.ok ? 0 : 1,
          selfUpdateRc: postPublishResult.steps?.selfUpdate ?? null,
          notesPage: postPublishResult.notesPage ?? null,
          notesDetail: postPublishResult.notesDetail ?? null,
        });
        if (!postPublishOk) {
          return {
            ok: false,
            diff: `post-publish local docs verify mismatch: ok=${postPublishResult.ok} notesPage=${postPublishResult.notesPage}`,
            reason: 'post-publish local docs verify failed',
          };
        }

        // 4. Notes page HTTP 200 -> ok=true, notesPage='ok'
        const http200Logs: string[] = [];
        const http200Result = await verifyRelease(
          { version: VERSION, log: (line) => http200Logs.push(line) },
          makeRunner({ notesCurlResult: { status: 0, stdout: '200', stderr: '' } }),
        );
        const http200Ok =
          http200Result.ok === true &&
          http200Result.notesPage === 'ok' &&
          http200Logs.join('\n').includes('노트 페이지 ok');

        ctx.recorder.event('verify.notes-http-200', {
          ok: http200Ok,
          verifyRc: http200Result.ok ? 0 : 1,
          notesPage: http200Result.notesPage ?? null,
        });
        if (!http200Ok) {
          return { ok: false, diff: `http 200 notes verify failed: ok=${http200Result.ok}`, reason: 'http 200 notes check failed' };
        }

        // 5. Failure path A: unreadable notes (curl rc=22, stdout='000') + successful local docs -> deferred fallback logged
        const unreadableLogs: string[] = [];
        const unreadableResult = await verifyRelease(
          { version: VERSION, docsResultPath: localDocsOkPath, log: (line) => unreadableLogs.push(line) },
          makeRunner({ notesCurlResult: { status: 22, stdout: '000', stderr: 'curl: (22) HTTP error' } }),
        );
        const unreadableOk =
          unreadableResult.ok === true &&
          unreadableResult.notesPage === 'deferred' &&
          unreadableResult.notesDetail === EXPECTED_DEFERRED_DETAIL &&
          unreadableLogs.join('\n').includes(`보류(${EXPECTED_DEFERRED_DETAIL})`);

        ctx.recorder.event('verify.unreadable-notes-local-docs-fallback', {
          ok: unreadableOk,
          verifyRc: unreadableResult.ok ? 0 : 1,
          notesPage: unreadableResult.notesPage ?? null,
          notesDetail: unreadableResult.notesDetail ?? null,
        });
        if (!unreadableOk) {
          return { ok: false, diff: 'unreadable notes fallback to local docs failed', reason: 'unreadable notes fallback failed' };
        }

        // 6. Failure path B: failed docs stage (rc=1, pagesHost=local) -> verify fails (ok=false / rc=1) with logged outcome
        const failedDocsPath = join(home, 'docs-result-failed.json');
        writeFileSync(
          failedDocsPath,
          JSON.stringify({
            version: VERSION,
            pagesHost: 'local',
            rc: 1,
            notesSourcePresent: false,
            pagesRegistered: false,
          }),
        );
        const failedDocsLogs: string[] = [];
        const failedDocsResult = await verifyRelease(
          { version: VERSION, docsResultPath: failedDocsPath, log: (line) => failedDocsLogs.push(line) },
          makeRunner({ notesCurlResult: { status: 0, stdout: '404', stderr: '' } }),
        );
        const failedDocsLogJoined = failedDocsLogs.join('\n');
        const failedDocsOk =
          failedDocsResult.ok === false &&
          failedDocsResult.notesPage === 'missing' &&
          failedDocsResult.notesDetail === 'docs rc=1 (local)' &&
          failedDocsLogJoined.includes('⛔') &&
          failedDocsLogJoined.includes('없음(docs rc=1 (local))');

        ctx.recorder.event('verify.failed-docs-fails-closed', {
          ok: failedDocsOk,
          verifyRc: failedDocsResult.ok ? 0 : 1,
          notesPage: failedDocsResult.notesPage ?? null,
          notesDetail: failedDocsResult.notesDetail ?? null,
        });
        if (!failedDocsOk) {
          return { ok: false, diff: 'failed docs stage did not fail closed', reason: 'failed docs stage did not fail verify' };
        }

        // 7. Fail-closed edge checks: broken deploy (source + pages registered yet 404) & corrupt receipt
        const brokenDeployPath = join(home, 'docs-result-broken.json');
        writeFileSync(
          brokenDeployPath,
          JSON.stringify({
            version: VERSION,
            pagesHost: 'local',
            rc: 0,
            notesSourcePresent: true,
            pagesRegistered: true,
          }),
        );
        const brokenDeployResult = await verifyRelease(
          { version: VERSION, docsResultPath: brokenDeployPath, log: () => {} },
          makeRunner({ notesCurlResult: { status: 0, stdout: '404', stderr: '' } }),
        );
        const corruptPath = join(home, 'docs-result-corrupt.json');
        writeFileSync(corruptPath, '{not-json');
        const corruptResult = await verifyRelease(
          { version: VERSION, docsResultPath: corruptPath, log: () => {} },
          makeRunner({ notesCurlResult: { status: 0, stdout: '404', stderr: '' } }),
        );
        const failClosedEdgesOk =
          brokenDeployResult.ok === false &&
          brokenDeployResult.notesPage === 'missing' &&
          brokenDeployResult.notesDetail === 'docs rc=0 (local) · 원본 등록됨에도 라이브 404' &&
          corruptResult.ok === false &&
          corruptResult.notesPage === 'missing';

        ctx.recorder.event('verify.fail-closed-edges', {
          ok: failClosedEdgesOk,
          brokenDeployDetail: brokenDeployResult.notesDetail ?? null,
          corruptNotesPage: corruptResult.notesPage ?? null,
        });
        if (!failClosedEdgesOk) {
          return { ok: false, diff: 'fail-closed edge check failed', reason: 'broken deploy / corrupt receipt did not fail closed' };
        }

        ctx.recorder.event('external-evidence', {
          requirement: 'cloud-hq 12-03 rehearsal record',
          status: 'not measured by simulation',
        });
        ctx.recorder.event('deferred-scope', {
          otherPublishingEnvironments: 'deferred independently',
        });

        // 8. Literal done-when predicate: inject self-update rc=2 + pagesHost=local docs rc=0 -> expect verify rc=0 and both decision rationales logged.
        // On main (#41966), verifyRelease avoids rc=2 by attaching ELANOUS_ACTOR to self-update rather than accepting injected self-update rc=2.
        const injectedRc2Logs: string[] = [];
        const injectedRc2Result = await verifyRelease(
          { version: VERSION, docsResultPath: localDocsOkPath, log: (line) => injectedRc2Logs.push(line) },
          makeRunner({
            notesCurlResult: { status: 0, stdout: '404', stderr: '' },
            selfUpdate: {
              mode: 'fixed',
              status: 2,
              stdout: JSON.stringify({
                exitCode: 2,
                installedVersion: null,
                decision: null,
                restarted: false,
                reason: 'rail ledger refused: self-update rc=2 injected',
              }),
            },
          }),
        );
        const injectedRc2LogJoined = injectedRc2Logs.join('\n');
        const injectedVerifyRc = injectedRc2Result.ok ? 0 : 1;
        const selfUpdateRc2RationaleObserved =
          injectedRc2Result.steps?.selfUpdate === 2 &&
          injectedRc2LogJoined.includes('self-update rc=2') &&
          injectedRc2Result.ok === true;
        const localDocsRationaleObserved =
          injectedRc2LogJoined.includes(`보류(${EXPECTED_DEFERRED_DETAIL}) — ${NOTES_URL}`);
        const injectedRc2Ok =
          injectedVerifyRc === 0 &&
          selfUpdateRc2RationaleObserved &&
          localDocsRationaleObserved;

        ctx.recorder.event('verify.injected-self-update-rc2', {
          ok: injectedRc2Ok,
          verifyRc: injectedVerifyRc,
          injectedSelfUpdateRc: injectedRc2Result.steps?.selfUpdate ?? null,
          notesPage: injectedRc2Result.notesPage ?? null,
          selfUpdateRc2RationaleObserved,
          localDocsRationaleObserved,
        });
        if (!injectedRc2Ok) {
          ctx.recorder.event('simkit.metric', { tasks: 7, completed: 6, hints: 0, calls: 7 });
          return {
            ok: false,
            diff: `injected self-update rc=2 returned verifyRc=${injectedVerifyRc} (expected 0; selfUpdate=${injectedRc2Result.steps?.selfUpdate ?? 'null'}, notesPage=${injectedRc2Result.notesPage ?? 'null'})`,
            reason: 'verifyRelease returns rc=1 instead of rc=0 when self-update rc=2 is injected',
          };
        }

        ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: 7 });

        return { ok: true, reason: 'release verify accepts injected self-update rc=2 with local docs-result fallback and fails closed on docs failure' };
      } finally {
        for (const key of ['ELANOUS_ACTOR', 'ELANOUS_TRACK', 'ELANOUS_SEAT'] as const) {
          if (savedEnv[key] === undefined) delete process.env[key];
          else process.env[key] = savedEnv[key];
        }
      }
    },
  },
];
