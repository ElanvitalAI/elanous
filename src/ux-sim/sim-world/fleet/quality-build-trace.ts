import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishRelease, type Runner } from '../../../cli/release-cli.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-BUILD-TRACE', title: 'Published file trace lookup',
  async run(ctx) {
    const root = ctx.universeRoot, dist = join(root, 'dist');
    mkdirSync(dist, { recursive: true });
    const file = join(dist, 'app.tgz');
    writeFileSync(file, 'published bytes');
    const hash = createHash('sha256').update('published bytes').digest('hex');
    writeFileSync(join(dist, 'SHA256SUMS'), `${hash}  app.tgz\n`);
    writeFileSync(join(root, 'release.json'), JSON.stringify({ version: '1.2.3', tag: 'v1.2.3', prerelease: false, publicRepo: 'example/app', sourceRef: 'main', sourceCommit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', publicCommit: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', publicDir: root, distDir: dist, files: [{ name: 'app.tgz', sha256: hash, bytes: 15 }], webUi: true, e2e: { ran: true, ok: true }, preparedAt: '2026-01-01' }));
    const notes = join(root, 'notes'); writeFileSync(notes, 'notes');
    const runner: Runner = (command, args) => ({ status: command === 'gh' && args[1] === 'view' || command === 'git' && args[0] === 'show-ref' ? 1 : 0, stdout: command === 'git' && args[0] === 'rev-parse' ? 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' : '', stderr: '' });
    await publishRelease({ dir: root, notesFile: notes, yes: true, repoRoot: root, instanceRoot: root, ledgerRoot: root, log: () => {} }, runner);
    const lookup = (path: string) => simCli(['release', 'trace', path], { mode: 'spawn', allowPaths: [['release', 'trace']], stateRoot: root, configRoot: root, timeoutMs: 120000 });
    const result = await lookup(file);
    if (result.exitCode !== 0 || !result.stdout.includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') || !result.stdout.includes('github.com/example/app') || !result.stdout.includes('"checksums": "passed"') || !result.stdout.includes('"ok": true')) return simWorldFailure('published file identifies commit checks and server', result.stdout + result.stderr);
    writeFileSync(file, 'different bytes');
    const different = await lookup(file);
    if (different.exitCode !== 0 || !different.stdout.includes('No traceability record exists')) return simWorldFailure('different content is not found', different.stdout + different.stderr);
    const old = join(root, 'old'); writeFileSync(old, 'old file');
    const legacy = join(root, 'release', '0.9.0'); mkdirSync(legacy, { recursive: true }); writeFileSync(join(legacy, 'release.json'), '{"version":"0.9.0"}');
    const absent = await lookup(old);
    if (absent.exitCode !== 0 || !absent.stdout.includes('No traceability record exists')) return simWorldFailure('old file explicitly has no record', absent.stdout + absent.stderr);
    ctx.recorder.event('file-trace', { published: true, different: true, old: true });
    return { ok: true };
  },
}];
