import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadEvidenceCommandPolicy, parseEvidenceRunCommand } from '../../../release-loop/checklist-evidence-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-EVIDENCE-CMD-POLICY-YAML',
    title: 'Evidence command patterns follow judging policy and registered Elan scenes',
    async run(ctx) {
      const file = join(ctx.universeRoot, 'judging.yaml');
      const { evidence_command } = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/judging.yaml'), 'utf8'));
      // Replace each verb in the isolated policy. Both the retired and replacement spellings must flip.
      Object.assign(evidence_command.patterns, {
        bun_test: 'verify +(?<paths>.+)',
        sim_run: 'simulate +(?<ref>[^ ]+)(?<tail>.*)',
        sim_elan: 'exercise +(?<agent>[^ ]+)(?<tail>.*)',
      });
      writeFileSync(file, stringify({ evidence_command }));
      const shipped = loadEvidenceCommandPolicy();
      const changed = loadEvidenceCommandPolicy(file);
      for (const [command, original, edited] of [
        ['bun test src/example.test.ts', true, false],
        ['eln sim run supervisors/PRINCIPLES-DOOR', true, false],
        ['eln sim elan brd --scene BRD-DENY-LIST', true, false],
        ['verify src/example.test.ts', false, true],
        ['eln simulate supervisors/PRINCIPLES-DOOR', false, true],
        ['eln exercise brd --scene BRD-DENY-LIST', false, true],
        ['eln sim elan unknown-agent', false, false],
        ['eln sim elan brd --scene UNKNOWN', false, false],
        ['eln sim elan brd --scene DSP-LINT-REFUSED', false, false],
        ['eln exercise brd --scene UNKNOWN', false, false],
        ['bun test ../outside.test.ts', false, false],
        ['eln sim elan brd --brain live', false, false],
        ['bun test x.test.ts && echo ok', false, false],
      ] as const) {
        const before = 'argv' in parseEvidenceRunCommand(command, shipped);
        const after = 'argv' in parseEvidenceRunCommand(command, changed);
        ctx.recorder.event('evidence-command', { command, before, after });
        if (before !== original || after !== edited)
          return simWorldFailure('Evidence policy mismatch', `${command} returned ${before}/${after}, expected ${original}/${edited}`);
      }
      return { ok: true };
    },
  },
];
