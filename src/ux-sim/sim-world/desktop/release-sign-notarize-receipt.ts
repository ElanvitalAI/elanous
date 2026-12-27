import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { publishRelease, type Runner } from '../../../cli/release-cli.js';
import { createRun, markDone, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { loadRunLedger } from '../../../self-implement/run-ledger.js';
import { recordReleaseDesktopSignNotarize } from '../../../self-implement/runtime-overlay-run-steps.js';
import type { SimWorldScenario } from '../types.js';

const syntheticProbes = (nowFn: () => Date): ExecDeps['probes'] => ({
  now: nowFn,
  watch: async () => null,
  mtimeMs: () => null,
  readJson: () => null,
  readLines: () => [],
  cells: async () => [],
  idleSeats: async () => [],
  landedCount: async () => 0,
  handsUpCount: async () => 0,
  publishedVersions: async () => [],
  installedVersion: async () => null,
});

function stageReleaseFixture(root: string, version: string, dmgName: string) {
  const out = join(root, 'prepared');
  const distDir = join(out, 'dist');
  const publicDir = join(out, 'public');
  const notesFile = join(root, 'notes.md');
  const stateRoot = join(root, 'state');
  mkdirSync(distDir, { recursive: true });
  mkdirSync(publicDir, { recursive: true });
  writeFileSync(notesFile, `# ${version}\n\nVerified macOS DMG release\n`);
  const dmgPath = join(distDir, dmgName);
  const tgzPath = join(distDir, 'elanous.tgz');
  writeFileSync(dmgPath, 'synthetic-dmg-payload');
  writeFileSync(tgzPath, 'synthetic-tgz-payload');
  const fileNames = [dmgName, 'elanous.tgz'];
  const sums = fileNames
    .map((name) => `${createHash('sha256').update(readFileSync(join(distDir, name))).digest('hex')}  ${name}\n`)
    .join('');
  writeFileSync(join(distDir, 'SHA256SUMS'), sums);
  const files = fileNames.map((name) => {
    const body = readFileSync(join(distDir, name));
    return { name, sha256: createHash('sha256').update(body).digest('hex'), bytes: body.byteLength };
  });
  writeFileSync(join(out, 'release.json'), JSON.stringify({
    version,
    tag: `v${version}`,
    prerelease: false,
    publicRepo: 'ElanvitalAI/elanous',
    sourceRef: 'origin/main',
    sourceCommit: 'a'.repeat(40),
    publicCommit: 'b'.repeat(40),
    publicDir,
    distDir,
    files,
    webUi: true,
    e2e: { ran: false },
    preparedAt: '2026-12-09T05:00:00.000Z',
  }));
  return { out, distDir, notesFile, stateRoot, dmgPath };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-SIGN-NOTARIZE-RECEIPT',
    title: 'The live release graph records a verified notarized DMG receipt',
    async run(ctx) {
      const version = '0.4.7';
      const signing = {
        keychainPath: '/keychains/release.keychain-db',
        keychainPassword: 'synthetic-keychain-secret',
        identity: 'Developer ID Application: Elanous Release (TEAM123)',
        notaryProfile: 'elanous-notary-profile',
      };
      const clock = {
        rehearsalAt: '2026-12-09T00:00:00.000Z',
        cutAt: '2026-12-09T01:00:00.000Z',
        publishAt: '2026-12-09T02:00:00.000Z',
      };
      const pregateOpts = { pregateHosts: ['synth-host'] as const };
      const passRoot = join(ctx.universeRoot, 'pass');
      const passFx = stageReleaseFixture(passRoot, version, 'Elanous-0.4.7-arm64.dmg');
      const directRunId = `run-release-sign-s${ctx.seed}`;

      const direct = recordReleaseDesktopSignNotarize({
        runId: directRunId,
        timestamp: '2026-12-09T02:00:00.000Z',
        signing: { dmgPath: passFx.dmgPath, ...signing },
        ledgerRoot: passRoot,
        run: (file, args) => ({
          status: 0,
          stdout: file === 'xcrun' && args[0] === 'notarytool' ? '{"status":"Accepted"}' : '',
          stderr: file === 'spctl' ? `${passFx.dmgPath}: accepted\nsource=Notarized Developer ID\n` : '',
        }),
      });
      ctx.recorder.event('release.desktop.direct-receipt', { receipt: direct.receipt, entry: direct.entry });
      if (direct.receipt.spctl.source !== 'Notarized Developer ID' || direct.receipt.staplerValidate.exitCode !== 0) {
        return { ok: false, diff: 'direct receipt mismatch' };
      }

      let now = new Date('2026-12-09T02:00:00.000Z');
      createRun(passFx.stateRoot, { version, quick: true, clock, notesFile: passFx.notesFile, prepDir: passFx.out }, now, pregateOpts);
      for (const step of ['notes', 'roster', 'cut', 'cut-push', 'prepare', 'go', 'notes-public']) {
        markDone(passFx.stateRoot, version, step, 'OP', `ok-${step}`, now, pregateOpts);
      }
      const passCalls: string[] = [];
      const passRunner: Runner = (cmd, args) => {
        passCalls.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
        if (cmd === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
        if (cmd === 'git' && args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' };
        if (cmd === 'git' && args[0] === 'ls-remote') return { status: 0, stdout: '', stderr: '' };
        if (cmd === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
        if (cmd === 'xcrun' && args[0] === 'notarytool') return { status: 0, stdout: '{"status":"Accepted"}', stderr: '' };
        if (cmd === 'spctl') return { status: 0, stdout: `${passFx.dmgPath}: accepted\n`, stderr: 'source=Notarized Developer ID\n' };
        return { status: 0, stdout: '', stderr: '' };
      };
      const pendingPass: Array<Promise<void>> = [];
      const passDeps: ExecDeps = {
        stateRoot: passFx.stateRoot,
        mode: () => 'live',
        now: () => now,
        detect: async () => null,
        probes: syntheticProbes(() => now),
        planOptions: pregateOpts,
        post: () => 'msg-pass',
        alive: () => true,
        start: (step, _cmd, _logPath, rcPath) => {
          if (step.id === 'publish') {
            pendingPass.push(
              publishRelease({
                dir: passFx.out,
                notesFile: passFx.notesFile,
                yes: true,
                repoRoot: passRoot,
                instanceRoot: passRoot,
                ledgerRoot: passRoot,
                desktopSigning: signing,
                runId: `${directRunId}-live`,
                runLedgerRoot: passRoot,
                receiptPath: join(dirname(rcPath), `${step.id}.receipt.json`),
                log: () => {},
              }, passRunner).then(() => {
                writeFileSync(rcPath, '0\n');
              }),
            );
          } else {
            writeFileSync(rcPath, '0\n');
          }
          return 7001;
        },
      };
      await tickRelease(version, passDeps);
      await Promise.all(pendingPass);
      now = new Date('2026-12-09T02:01:00.000Z');
      await tickRelease(version, passDeps);

      const releaseRows = readLedger(passFx.stateRoot, version);
      const dmgReceiptRow = releaseRows.find((row) => row.kind === 'release-sign-notarize-receipt');
      const runRows = loadRunLedger(`${directRunId}-live`, passRoot) ?? [];
      ctx.recorder.event('release.desktop.live-graph-pass', {
        dmgReceiptRow,
        runLedgerCount: runRows.length,
        spctlIndex: passCalls.indexOf('spctl -a -vv'),
        ghCreateIndex: passCalls.indexOf('gh release create'),
      });
      if (!dmgReceiptRow
        || (dmgReceiptRow.spctl as { source?: string; accepted?: boolean } | undefined)?.source !== 'Notarized Developer ID'
        || (dmgReceiptRow.staplerValidate as { exitCode?: number } | undefined)?.exitCode !== 0
        || JSON.stringify(releaseRows).includes(signing.keychainPassword)
        || runRows.length !== 1) {
        return { ok: false, diff: 'missing or unverified live release graph receipt' };
      }

      const failRoot = join(ctx.universeRoot, 'fail');
      const failFx = stageReleaseFixture(failRoot, version, 'Elanous-0.4.7-arm64.dmg');
      let failNow = new Date('2026-12-09T02:00:00.000Z');
      createRun(failFx.stateRoot, { version, quick: true, clock, notesFile: failFx.notesFile, prepDir: failFx.out }, failNow, pregateOpts);
      for (const step of ['notes', 'roster', 'cut', 'cut-push', 'prepare', 'go', 'notes-public']) {
        markDone(failFx.stateRoot, version, step, 'OP', `ok-${step}`, failNow, pregateOpts);
      }
      const failCalls: string[] = [];
      const failRunner: Runner = (cmd, args) => {
        failCalls.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
        if (cmd === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
        if (cmd === 'xcrun' && args[0] === 'notarytool') return { status: 0, stdout: '{"status":"Accepted"}', stderr: '' };
        if (cmd === 'spctl') return { status: 3, stdout: '', stderr: 'source=Developer ID\n' };
        return { status: 0, stdout: '', stderr: '' };
      };
      const pendingFail: Array<Promise<void>> = [];
      const failDeps: ExecDeps = {
        stateRoot: failFx.stateRoot,
        mode: () => 'live',
        now: () => failNow,
        detect: async () => null,
        probes: syntheticProbes(() => failNow),
        planOptions: pregateOpts,
        post: () => 'msg-fail',
        alive: () => true,
        start: (step, _cmd, _logPath, rcPath) => {
          if (step.id === 'publish') {
            pendingFail.push(
              publishRelease({
                dir: failFx.out,
                notesFile: failFx.notesFile,
                yes: true,
                repoRoot: failRoot,
                instanceRoot: failRoot,
                ledgerRoot: failRoot,
                desktopSigning: signing,
                runId: `${directRunId}-fail`,
                runLedgerRoot: failRoot,
                receiptPath: join(dirname(rcPath), `${step.id}.receipt.json`),
                log: () => {},
              }, failRunner).then(
                () => { writeFileSync(rcPath, '0\n'); },
                () => { writeFileSync(rcPath, '1\n'); },
              ),
            );
          } else {
            writeFileSync(rcPath, '0\n');
          }
          return 7002;
        },
      };
      await tickRelease(version, failDeps);
      await Promise.all(pendingFail);
      failNow = new Date('2026-12-09T02:01:00.000Z');
      const failSummary = await tickRelease(version, failDeps);
      ctx.recorder.event('release.desktop.live-graph-fail', {
        hardStopStep: failSummary.hardStop?.step ?? null,
        failCalls,
      });
      if (failSummary.hardStop?.step !== 'publish'
        || failCalls.includes('git push origin')
        || failCalls.includes('gh release create')) {
        return { ok: false, diff: 'publish was not blocked on Gatekeeper/stapler verification failure' };
      }

      ctx.recorder.event('simkit.metric', { name: 'verified_dmg_receipt_checks', value: 3, unit: 'count' });
      return { ok: true };
    },
  },
];
