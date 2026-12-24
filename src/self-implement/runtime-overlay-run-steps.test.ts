import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { publishRelease, type Runner } from '../cli/release-cli.js';
import { createRun, markDone, readLedger, tickRelease, type ExecDeps } from '../release-loop/release-graph-exec.js';
import type { SigningOptions } from './desktop-sign-notarize.js';
import type { GraphTemplateSpec } from './graph-yaml.js';
import { appendRunLedgerEntries, appendRunLedgerEntry, loadRunLedger } from './run-ledger.js';
import { projectRunLedgerSteps } from './run-step-projection.js';
import { recordReleaseDesktopSignNotarize, runtimeOverlayRunSteps } from './runtime-overlay-run-steps.js';

const runId = 'run-03096144-0000-4000-8000-000000000001';
const timestamp = '2026-10-29T06:20:00.000Z';
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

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

const node = (nodeId: string, kind = 'agent') => ({ nodeId, kind, recipe: `cmd:${nodeId}`, maxVisits: 1 });
const before: GraphTemplateSpec = {
  graphId: 'research-runtime', version: 1, entryNode: 'question', terminalNodes: ['terminal'],
  nodes: ['question', 'search', 'read', 'synthesise', 'review', 'terminal'].map((nodeId) => node(nodeId)),
  edges: [
    { from: 'question', to: 'search' }, { from: 'search', to: 'read' }, { from: 'read', to: 'synthesise' },
    { from: 'synthesise', to: 'review' }, { from: 'review', on: 'outcome', map: { pass: 'terminal', fail: 'terminal' } },
  ],
};
const after: GraphTemplateSpec = {
  ...before,
  nodes: [...before.nodes, node('source-audit', 'judge')],
  edges: [
    ...before.edges.slice(0, -1),
    { from: 'review', on: 'outcome', map: { pass: 'terminal', fail: 'source-audit' } },
    { from: 'source-audit', to: 'terminal' },
  ],
};

describe('runtimeOverlayRunSteps', () => {
  test('E4 fixed ledger replay records an atomic runtime-overlay structural batch in the lifecycle seq domain', () => {
    const root = mkdtempSync(join(tmpdir(), 'runtime-overlay-run-steps-'));
    roots.push(root);
    const steps = runtimeOverlayRunSteps({
      runId, timestamp, before, after, overlayIds: ['research-runtime-empty-terminal'], round: 1,
    });
    expect(steps).toEqual([
      expect.objectContaining({ event: 'node-added', data: expect.objectContaining({ node: 'source-audit', kind: 'judge', decider: 'runtime-overlay' }) }),
      expect.objectContaining({ event: 'edge-rerouted', data: expect.objectContaining({ from: 'review', outcome: 'fail', was: 'terminal', to: 'source-audit' }) }),
      expect.objectContaining({ event: 'edge-rerouted', data: expect.objectContaining({ from: 'source-audit', outcome: '$default', was: '$absent', to: 'terminal' }) }),
    ]);

    appendRunLedgerEntry({ timestamp, runId, event: 'pipeline-node-entry', data: { node: 'question', visit: 1 } }, root);
    const unserializable = { ...steps[1]!, data: { ...steps[1]!.data, invalid: 1n } };
    expect(() => appendRunLedgerEntries([steps[0]!, unserializable], root)).toThrow();
    expect(loadRunLedger(runId, root)).toHaveLength(1);
    appendRunLedgerEntries(steps, root);
    const projection = projectRunLedgerSteps(runId, loadRunLedger(runId, root)!);

    expect(projection.complete).toBe(true);
    expect(projection.steps.map((step) => [step.seq, step.type])).toEqual([
      [1, 'node-enter'], [2, 'node-added'], [3, 'edge-rerouted'], [4, 'edge-rerouted'],
    ]);
    expect(projection.steps.filter((step) => step.type === 'node-added')).toHaveLength(1);
    expect(projection.steps.filter((step) => step.type === 'edge-rerouted')).toHaveLength(2);
  });

  test('does not create structural records when a selected runtime overlay leaves graph structure unchanged', () => {
    expect(runtimeOverlayRunSteps({ runId, timestamp, before, after: before, overlayIds: ['budget-only'], round: 2 })).toEqual([]);
  });

  test('live release graph publish signs/notarizes staged DMG without opt-in switches and records spctl + stapler receipts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-sign-notarize-live-'));
    roots.push(root);
    const out = join(root, 'prepared');
    const distDir = join(out, 'dist');
    const publicDir = join(out, 'public');
    const notesFile = join(root, 'notes.md');
    const stateRoot = join(root, 'state');
    mkdirSync(distDir, { recursive: true });
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(notesFile, '# 0.4.7\n\nRelease notes\n');
    const dmgName = 'Elanous-0.4.7-arm64.dmg';
    const dmgPath = join(distDir, dmgName);
    const tgzPath = join(distDir, 'elanous.tgz');
    writeFileSync(dmgPath, 'synthetic-dmg-bytes');
    writeFileSync(tgzPath, 'synthetic-tgz-bytes');
    const sums = [dmgName, 'elanous.tgz']
      .map((name) => `${createHash('sha256').update(readFileSync(join(distDir, name))).digest('hex')}  ${name}\n`)
      .join('');
    writeFileSync(join(distDir, 'SHA256SUMS'), sums);
    const files = [dmgName, 'elanous.tgz'].map((name) => {
      const content = readFileSync(join(distDir, name));
      return { name, sha256: createHash('sha256').update(content).digest('hex'), bytes: content.byteLength };
    });
    writeFileSync(join(out, 'release.json'), JSON.stringify({
      version: '0.4.7', tag: 'v0.4.7', prerelease: false, publicRepo: 'ElanvitalAI/elanous',
      sourceRef: 'origin/main', sourceCommit: 'a'.repeat(40), publicCommit: 'b'.repeat(40),
      publicDir, distDir, files, webUi: true, e2e: { ran: false }, preparedAt: timestamp,
    }));

    const signing: Omit<SigningOptions, 'dmgPath'> = {
      keychainPath: '/keychains/release.keychain-db',
      keychainPassword: 'synthetic-password-secret',
      identity: 'Developer ID Application: Elanous Test (TEAM)',
      notaryProfile: 'elanous-notary-profile',
    };
    const direct = recordReleaseDesktopSignNotarize({
      runId: `${runId}-direct`,
      timestamp,
      signing: { dmgPath, ...signing },
      ledgerRoot: root,
      run: (file, args) => ({
        status: 0,
        stdout: file === 'xcrun' && args[0] === 'notarytool' ? '{"status":"Accepted"}' : '',
        stderr: file === 'spctl' ? `${dmgPath}: accepted\nsource=Notarized Developer ID\n` : '',
      }),
    });
    expect(direct.receipt).toEqual({
      ok: true,
      dmgPath,
      identity: signing.identity,
      notaryProfile: signing.notaryProfile,
      notarizationStatus: 'Accepted',
      codesignVerified: true,
      stapled: true,
      spctl: { accepted: true, source: 'Notarized Developer ID', exitCode: 0 },
      staplerValidate: { exitCode: 0, validated: true },
    });

    const version = '0.4.7';
    const clock = {
      rehearsalAt: '2026-12-08T00:00:00.000Z',
      cutAt: '2026-12-08T01:00:00.000Z',
      publishAt: '2026-12-08T02:00:00.000Z',
    };
    let now = new Date('2026-12-08T02:00:00.000Z');
    const pregateOpts = { pregateHosts: ['msb1'] as const };
    createRun(stateRoot, { version, quick: true, clock, notesFile, prepDir: out }, now, pregateOpts);
    // #43408 validates transitive ancestors even when prepare was manually marked.
    for (const step of ['notes', 'roster', 'cut', 'cut-push', 'prepare', 'go', 'notes-public']) {
      markDone(stateRoot, version, step, 'OP', `verified-${step}`, now, pregateOpts);
    }

    const calls: string[] = [];
    const cliRunner: Runner = (cmd, args) => {
      calls.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
      if (cmd === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'show-ref') return { status: 1, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'ls-remote') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
      if (cmd === 'xcrun' && args[0] === 'notarytool') return { status: 0, stdout: '{"status":"Accepted"}', stderr: '' };
      if (cmd === 'spctl') return { status: 0, stdout: `${dmgPath}: accepted\n`, stderr: 'source=Notarized Developer ID\n' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const pendingExecs: Array<Promise<void>> = [];
    const deps: ExecDeps = {
      stateRoot,
      mode: () => 'live',
      now: () => now,
      detect: async () => null,
      probes: syntheticProbes(() => now),
      planOptions: pregateOpts,
      post: () => 'msg-1',
      alive: () => true,
      start: (step, _cmd, _logPath, rcPath) => {
        if (step.id === 'publish') {
          const receiptPath = join(dirname(rcPath), `${step.id}.receipt.json`);
          pendingExecs.push(
            publishRelease({
              dir: out,
              notesFile,
              yes: true,
              repoRoot: root,
              instanceRoot: root,
              ledgerRoot: root,
              desktopSigning: signing,
              runId,
              runLedgerRoot: root,
              receiptPath,
              log: () => {},
            }, cliRunner).then(() => {
              writeFileSync(rcPath, '0\n');
            }),
          );
        } else {
          writeFileSync(rcPath, '0\n');
        }
        return 9001;
      },
    };

    await tickRelease(version, deps);
    await Promise.all(pendingExecs);
    now = new Date('2026-12-08T02:01:00.000Z');
    await tickRelease(version, deps);

    const signIndex = calls.indexOf('spctl -a -vv');
    const pushIndex = calls.indexOf('git push origin');
    const ghCreateIndex = calls.indexOf('gh release create');
    expect(signIndex).toBeGreaterThan(-1);
    expect(pushIndex).toBeGreaterThan(signIndex);
    expect(ghCreateIndex).toBeGreaterThan(signIndex);

    const releaseLedger = readLedger(stateRoot, version);
    const dmgLedgerEvent = releaseLedger.find((row) => row.kind === 'release-sign-notarize-receipt');
    expect(dmgLedgerEvent).toMatchObject({
      kind: 'release-sign-notarize-receipt',
      step: 'publish',
      dmgPath,
      spctl: { accepted: true, source: 'Notarized Developer ID', exitCode: 0 },
      staplerValidate: { exitCode: 0, validated: true },
    });
    expect(JSON.stringify(releaseLedger)).not.toContain(signing.keychainPassword);

    const runRows = loadRunLedger(runId, root) ?? [];
    const runDmgRow = runRows.find((row) => row.event === 'release-sign-notarize-receipt');
    expect(runDmgRow?.data).toMatchObject({
      dmgPath,
      spctl: { accepted: true, source: 'Notarized Developer ID', exitCode: 0 },
      staplerValidate: { exitCode: 0, validated: true },
    });
    expect(JSON.parse(readFileSync(join(root, 'release', version, 'release.json'), 'utf8')).desktopDmgReceipt).toMatchObject({
      spctl: { accepted: true, source: 'Notarized Developer ID', exitCode: 0 },
      staplerValidate: { exitCode: 0, validated: true },
    });
  });

  test('live release graph publish aborts before git push / gh release create when spctl or stapler validation fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'release-sign-notarize-fail-'));
    roots.push(root);
    const out = join(root, 'prepared');
    const distDir = join(out, 'dist');
    const publicDir = join(out, 'public');
    const notesFile = join(root, 'notes.md');
    const stateRoot = join(root, 'state');
    mkdirSync(distDir, { recursive: true });
    mkdirSync(publicDir, { recursive: true });
    writeFileSync(notesFile, '# 0.4.7\n\nRelease notes\n');
    const dmgName = 'Elanous-0.4.7-arm64.dmg';
    writeFileSync(join(distDir, dmgName), 'synthetic-dmg-bytes');
    const sum = createHash('sha256').update(readFileSync(join(distDir, dmgName))).digest('hex');
    writeFileSync(join(distDir, 'SHA256SUMS'), `${sum}  ${dmgName}\n`);
    writeFileSync(join(out, 'release.json'), JSON.stringify({
      version: '0.4.7', tag: 'v0.4.7', prerelease: false, publicRepo: 'ElanvitalAI/elanous',
      sourceRef: 'origin/main', sourceCommit: 'a'.repeat(40), publicCommit: 'b'.repeat(40),
      publicDir, distDir, files: [{ name: dmgName, sha256: sum, bytes: 19 }], webUi: true, e2e: { ran: false }, preparedAt: timestamp,
    }));

    const version = '0.4.7';
    const clock = {
      rehearsalAt: '2026-12-08T00:00:00.000Z',
      cutAt: '2026-12-08T01:00:00.000Z',
      publishAt: '2026-12-08T02:00:00.000Z',
    };
    let now = new Date('2026-12-08T02:00:00.000Z');
    const pregateOpts = { pregateHosts: ['msb1'] as const };
    createRun(stateRoot, { version, quick: true, clock, notesFile, prepDir: out }, now, pregateOpts);
    // #43408 validates transitive ancestors even when prepare was manually marked.
    for (const step of ['notes', 'roster', 'cut', 'cut-push', 'prepare', 'go', 'notes-public']) {
      markDone(stateRoot, version, step, 'OP', `verified-${step}`, now, pregateOpts);
    }

    const calls: string[] = [];
    const failingRunner: Runner = (cmd, args) => {
      calls.push(`${cmd} ${args.slice(0, 2).join(' ')}`);
      if (cmd === 'gh' && args[1] === 'view') return { status: 1, stdout: '', stderr: '' };
      if (cmd === 'xcrun' && args[0] === 'notarytool') return { status: 0, stdout: '{"status":"Accepted"}', stderr: '' };
      if (cmd === 'spctl') return { status: 3, stdout: '', stderr: 'source=Developer ID\n' };
      return { status: 0, stdout: '', stderr: '' };
    };

    const pendingExecs: Array<Promise<void>> = [];
    const deps: ExecDeps = {
      stateRoot,
      mode: () => 'live',
      now: () => now,
      detect: async () => null,
      probes: syntheticProbes(() => now),
      planOptions: pregateOpts,
      post: () => 'msg-1',
      alive: () => true,
      start: (step, _cmd, _logPath, rcPath) => {
        if (step.id === 'publish') {
          pendingExecs.push(
            publishRelease({
              dir: out,
              notesFile,
              yes: true,
              repoRoot: root,
              instanceRoot: root,
              ledgerRoot: root,
              desktopSigning: {
                keychainPath: '/keychains/release.keychain-db',
                keychainPassword: 'synthetic-password-secret',
                identity: 'Developer ID Application: Elanous Test (TEAM)',
                notaryProfile: 'elanous-notary-profile',
              },
              runId: `${runId}-fail`,
              runLedgerRoot: root,
              receiptPath: join(dirname(rcPath), `${step.id}.receipt.json`),
              log: () => {},
            }, failingRunner).then(
              () => { writeFileSync(rcPath, '0\n'); },
              () => { writeFileSync(rcPath, '1\n'); },
            ),
          );
        } else {
          writeFileSync(rcPath, '0\n');
        }
        return 9002;
      },
    };

    await tickRelease(version, deps);
    await Promise.all(pendingExecs);
    now = new Date('2026-12-08T02:01:00.000Z');
    const summary = await tickRelease(version, deps);

    expect(summary.hardStop?.step).toBe('publish');
    expect(calls).not.toContain('git push origin');
    expect(calls).not.toContain('gh release create');
    expect(readLedger(stateRoot, version).some((row) => row.kind === 'release-sign-notarize-receipt')).toBe(false);
    expect(loadRunLedger(`${runId}-fail`, root) ?? []).toEqual([]);
  });
});
