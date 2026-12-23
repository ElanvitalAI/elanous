import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { missingRequired } from '../../../kit/bottleneck-doctor/index.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BOTTLENECK-DOCTOR-LANDS-MISMEASURE-PROOF',
  title: 'Doctor measures 39 main squash merges despite two train receipts and a fresh 2/h snapshot',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'history.git');
    const now = Date.parse('2026-12-18T12:00:00Z');
    const at = new Date(now - 60_000).toISOString();
    mkdirSync(join(root, 'loops'), { recursive: true });
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'loops', 'throughput-controller.jsonl'), JSON.stringify({ at, lands: 2, greens: 50 }));
    writeFileSync(join(root, 'land-graph', 'train.jsonl'), [1, 2].map(pr =>
      JSON.stringify({ at, event: 'train.landed', pr })).join('\n'));
    execFileSync('git', ['init', '--quiet', '--bare', repo]);
    const ref = 'refs/remotes/origin/main';
    const commit = (subject: string, secondsAgo: number) =>
      `commit ${ref}\ncommitter Sim <sim@example.invalid> ${now / 1000 - secondsAgo} +0000\ndata ${subject.length}\n${subject}\n\n`;
    const input = commit('old (#40)', 3601) + Array.from({ length: 39 }, (_, i) => commit(`land (#${i + 1})`, 60)).join('')
      + commit('duplicate (#1)', 30) + commit('maintenance', 20) + commit('at end (#41)', 0);
    execFileSync('git', ['--git-dir', repo, 'fast-import', '--quiet'], { input });
    const config = loadDoctor();
    const read = () => observe(root, now, config, {
      idle: async () => null, jobKindZeroSuccess: async () => [], env: {},
      gitLog: args => spawnSync('git', ['--git-dir', repo, ...args], { encoding: 'utf8' }),
    });
    const measured = await read();
    execFileSync('git', ['--git-dir', repo, 'update-ref', '-d', ref]);
    const blind = await read();
    const evidence = { source: measured.landsSource, lands: measured.metrics.lands_per_hour,
      missing: missingRequired(blind, config.policy), failed: blind.probes?.git_lands };
    ctx.recorder.event('doctor.main-history', evidence);
    const land = (facts: typeof measured) => facts.capacity?.stages.find(row => row.id === 'land')?.value;
    if (evidence.source !== 'git:origin/main --first-parent' || evidence.lands !== 41 || land(measured) !== 41
      || blind.metrics.lands_per_hour !== null || land(blind) !== null || evidence.failed?.ok !== false
      || !evidence.missing.includes('lands_per_hour'))
      return { ok: false, reason: 'main measurement or unmeasured handoff lost', diff: JSON.stringify({ evidence, stage: [land(measured), land(blind)] }) };
    return { ok: true };
  },
}];
