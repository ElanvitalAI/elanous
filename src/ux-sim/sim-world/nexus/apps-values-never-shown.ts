import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerAppCommands } from '../../../cli/app-cli.js';
import { createAppRunLog } from '../../../nexus/apps/app-run-log.js';
import { createAppSourceSnapshot, AppSourceSnapshotError } from '../../../nexus/apps/app-source-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as buildScenes } from '../land/goal-post-land-core-66436-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-VALUES-NEVER-SHOWN',
  title: 'App secrets stay out of retained text and cloud source',
  async run(ctx) {
    const generated = () => Buffer.from(Array.from({ length: 24 }, () => Math.floor(ctx.random() * 256))).toString('hex');
    const value = generated();
    const log = createAppRunLog({ root: ctx.universeRoot, ownerId: 'member', runId: 'run', version: 'v', secrets: [value] });
    log.append('stdout', value.slice(0, 24));
    log.append('stdout', value.slice(24) + '\n');
    log.close();
    const kept = readFileSync(join(log.directory, 'current.jsonl'), 'utf8');
    if (kept.includes(value) || log.read()[0]?.line !== '[redacted · 48 characters]') {
      return simWorldFailure('Expected the split value masked in the kept log; observed missing or unmasked output.', 'split log unprotected');
    }
    const source = join(ctx.universeRoot, 'source');
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, 'app.ts'), 'sk-' + generated());
    let uploads = 0;
    let refusal: unknown;
    try {
      createAppSourceSnapshot({ appSlug: 'app', deploymentId: 'deployment', sourceRoot: source,
        objectStore: { put: () => { uploads++; }, head: () => ({ exists: false }), get: () => {}, list: () => [] }, record: () => {} });
    } catch (error) { refusal = error; }
    if (!(refusal instanceof AppSourceSnapshotError) || refusal.code !== 'secret-found' ||
        refusal.message !== 'source contains a secret-shaped value: app.ts' || uploads !== 0) {
      return simWorldFailure('Expected app.ts named and zero uploads; observed a missing refusal or an upload.', 'source sync unprotected');
    }
    const appsRoot = join(ctx.universeRoot, 'apps');
    const appDir = join(appsRoot, 'app');
    mkdirSync(appDir, { recursive: true });
    const sourceValue = 'sk-' + generated();
    writeFileSync(join(appDir, 'private-source.ts'), sourceValue);
    const errors: string[] = [];
    const output: string[] = [];
    let exitCode = 0;
    let builds = 0;
    let cliUploads = 0;
    const program = new Command();
    program.exitOverride();
    registerAppCommands(program, {
      appsRoot,
      objectStore: { put: () => { cliUploads++; }, head: () => ({ exists: false }), get: () => {}, list: () => [] },
      recordSnapshotEvent: () => {}, write: (text) => { output.push(text); }, error: (text) => { errors.push(text); },
      setExitCode: (code) => { exitCode = code; }, buildFromSource: () => { builds++; },
    });
    await program.parseAsync(['node', 'eln', 'app', 'build', 'app', '--deployment-id', 'deployment'], { from: 'node' });
    if (exitCode !== 1 || cliUploads !== 0 || builds !== 0 || output.length !== 0 ||
        errors.join('') !== 'app build: source contains a secret-shaped value: private-source.ts\n') {
      return simWorldFailure('Expected the app build command to name private-source.ts and refuse upload; observed a missing refusal or a build/upload.', 'source sync CLI unprotected');
    }
    const build = await buildScenes[0]!.run(ctx);
    if (!build.ok) return build;
    ctx.recorder.event('protected-boundaries', { retainedRunLog: true, sourceSnapshot: true, sourceCli: true, buildLog: true });
    return { ok: true };
  },
}];
