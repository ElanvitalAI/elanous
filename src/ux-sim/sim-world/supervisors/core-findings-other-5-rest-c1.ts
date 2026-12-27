// CORE-FINDINGS-OTHER-5-REST-C1 — exercise the real liaison summary-to-intake path.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadSimEvidencePolicy, passingSimSeed, publishSimReceipt, readSimSummaries } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorldsAtHead } from '../run-at-head.js';
import { simWorldScenarios as liaisonScenarios } from './tc-mail-482216.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-OTHER-5-REST-C1',
    title: 'The liaison summary receipt is consumed by isolated intake',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'two-commit-repo');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => {
        const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
        if (result.status !== 0) throw new Error(`git ${args[0]}: ${result.stderr}`); // not-policy: zero is the successful process exit code
        return result.stdout.trim();
      };
      const put = (path: string, text: string) => {
        const file = join(repo, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      };
      git('init', '-q');
      git('config', 'user.name', 'Simulation');
      git('config', 'user.email', 'simulation@example.invalid');
      const scene = 'ORIGINAL-HEAD-CASE';
      put('src/ux-sim/worlds/sim-world-supervisors.yaml', `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${scene}\n    module: src/ux-sim/sim-world/supervisors/original.ts\n`); // not-policy: pack schema version
      put('src/ux-sim/worlds/sim-world-expect.json', JSON.stringify({ schema: 1, entries: { [`supervisors/${scene}`]: { expect: 'green', greenSince: '2026-12-26', reason: 'Original product value is measured', productFiles: ['src/value.txt'] } } })); // not-policy: expectation schema version
      put('src/ux-sim/sim-world/supervisors/original.ts', `export const simWorldScenarios = [{ id: '${scene}', run(ctx) { const value = ctx.readProduct('src/value.txt').trim(); return value === 'original' ? { ok: true } : { ok: false, reason: 'wrong revision', diff: value }; } }];\n`);
      put('src/value.txt', 'original\n');
      git('add', '.');
      git('commit', '-qm', 'original');
      const original = git('rev-parse', 'HEAD');
      put('src/value.txt', 'later\n');
      git('add', '.');
      git('commit', '-qm', 'later');
      const later = git('rev-parse', 'HEAD');
      const runId = `48038-${original.slice(0, 12)}-s${ctx.seed}-${scene}`; // not-policy: fixture PR and head binding in the receipt format
      const summary = await runSimWorldsAtHead(repo, original, { worldId: 'supervisors', seed: ctx.seed, engine: 'both', only: scene,
        stateRoot: join(ctx.universeRoot, 'fixture-runs'), runId, expectBaseFile: null, isolate: 'inline' });
      const intake = join(ctx.universeRoot, 'fixture-intake');
      const policy = loadSimEvidencePolicy();
      const isolated = { ...policy, roots: [intake], publish: { root: intake, host: null } };
      const published = publishSimReceipt(summary.summaryPath, runId, isolated);
      const received = readSimSummaries(isolated).filter(row => row.runId === runId);
      const text = received.length === 1 ? JSON.stringify(received[0]!.summary) : undefined; // not-policy: one receipt per run
      const expected = { runId, head: original, seed: ctx.seed, world: 'supervisors', scene };
      const accepted = passingSimSeed(text, expected, isolated);
      const wrongHead = passingSimSeed(text, { ...expected, head: later }, isolated);
      const unchanged = git('rev-parse', 'HEAD') === later && readFileSync(join(repo, 'src/value.txt'), 'utf8').trim() === 'later';
      ctx.recorder.event('c1.original-head', { original, later, sourceHead: summary.sourceHead, published: !!published, accepted, wrongHead, unchanged });
      if (original === later || summary.sourceHead !== original || !published || received.length !== 1 || !accepted || wrongHead || !unchanged) // not-policy: one receipt per run
        return { ok: false, reason: 'original head receipt failed', diff: JSON.stringify({ original, later, sourceHead: summary.sourceHead, published, accepted, wrongHead, unchanged }) };
      const liaison = liaisonScenarios.find(item => item.id === 'TC-MAIL-482216');
      if (!liaison) return { ok: false, reason: 'liaison scene missing', diff: 'TC-MAIL-482216 is not registered' };
      const result = await liaison.run(ctx);
      ctx.recorder.event('c1.liaison-intake.result', { ok: result.ok, seed: ctx.seed });
      return result;
    },
  },
];
