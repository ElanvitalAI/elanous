import { mkdirSync, readFileSync, readdirSync, copyFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { parseEvidenceRunCommand as parseOrdinary, runEvidenceReceipt as receiveOrdinary } from '../../../release-loop/checklist-evidence-run.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47635', title: 'Alternative evidence spellings reach the receiving executor',
  async run(ctx) {
    const root = join(ctx.universeRoot, `evidence-${ctx.seed}-${ctx.engine}`);
    const repo = process.cwd();
    mkdirSync(join(root, 'src/release-loop'), { recursive: true });
    mkdirSync(join(root, 'graphs/policies'), { recursive: true });
    for (const name of readdirSync(join(repo, 'src'))) if (name !== 'release-loop') symlinkSync(join(repo, 'src', name), join(root, 'src', name));
    const copied = ['checklist-evidence-run.ts', 'checklist-evidence-remote-entry.ts'];
    for (const name of readdirSync(join(repo, 'src/release-loop'))) if (!copied.includes(name)) symlinkSync(join(repo, 'src/release-loop', name), join(root, 'src/release-loop', name));
    for (const name of copied) copyFileSync(join(repo, 'src/release-loop', name), join(root, 'src/release-loop', name));
    symlinkSync(resolve(repo, 'node_modules'), join(root, 'node_modules'));
    const policy = parse(readFileSync(join(repo, 'graphs/policies/judging.yaml'), 'utf8'));
    policy.evidence_command.patterns.bun_test = 'verify +(?<paths>.+)';
    policy.evidence_command.patterns.sim_run = policy.evidence_command.patterns.sim_run.replace('sim +run', 'check +run');
    policy.evidence_command.patterns.sim_elan = policy.evidence_command.patterns.sim_elan.replace('sim +elan', 'check +elan');
    writeFileSync(join(root, 'graphs/policies/judging.yaml'), stringify(policy));
    const { parseEvidenceRunCommand, runEvidenceReceipt } = await import(join(root, 'src/release-loop/checklist-evidence-run.ts'));
    const failures: string[] = [];
    const forms = [
      ['verify src/release-loop/checklist-evidence-run.test.ts', ['bun', 'test', 'src/release-loop/checklist-evidence-run.test.ts']],
      ['eln check run desktop/COREFIX-48405', ['eln', 'sim', 'run', 'desktop/COREFIX-48405']],
      ['eln check elan brd', ['eln', 'sim', 'elan', 'brd']],
    ] as const;
    for (const part of ['C1', 'E1', 'U1']) for (const [input, expected] of forms) {
      let observed: unknown;
      try {
        const parsed = parseEvidenceRunCommand(input);
        if ('refused' in parsed) observed = parsed.refused;
        else {
          const calls: string[][] = []; const receipts: string[] = [];
          const rc = runEvidenceReceipt(['run', 'cell', '0.4.27', 'host', 'hq', 'commit', ...parsed.argv], {
            cwd: repo, execute: (argv: readonly string[]) => { calls.push([...argv]); return { status: 0 }; },
            log: () => {}, print: (line: string) => { receipts.push(line); }, selfReportedHost: () => 'host', now: () => new Date(0),
          });
          observed = { parsed: parsed.argv, calls, rc, receipts: receipts.length };
        }
      } catch (e) { observed = String(e); }
      const execution = expected[0] === 'bun' ? ['bun', 'test', `./${expected[2]}`] : [...expected];
      const wanted = { parsed: [...expected], calls: [execution], rc: 0, receipts: 1 };
      if (JSON.stringify(observed) !== JSON.stringify(wanted)) failures.push(`${part}: ${input} expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(observed)}`);
    }
    for (const [, argv] of forms) {
      const input = argv.join(' '); const parsed = parseOrdinary(input);
      let observed: unknown;
      try {
        const calls: string[][] = [];
        const rc = receiveOrdinary(['run', 'cell', '0.4.27', 'host', 'hq', 'commit', ...argv], {
          cwd: repo, execute: (args) => { calls.push([...args]); return { status: 0 }; }, log: () => {}, print: () => {},
          selfReportedHost: () => 'host', now: () => new Date(0),
        });
        observed = { parsed: 'argv' in parsed ? parsed.argv : parsed.refused, rc, calls: calls.length };
      } catch (e) { observed = String(e); }
      const wanted = { parsed: [...argv], rc: 0, calls: 1 };
      if (JSON.stringify(observed) !== JSON.stringify(wanted)) failures.push(`E1: ordinary ${input} expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(observed)}`);
    }
    // Run the shipped remote entry, not a replacement executor: its child is the real test/sim CLI.
    const home = join(root, 'remote-home'); mkdirSync(home, { recursive: true });
    const liveForms = [
      ['verify src/release-loop/checklist-evidence-run.test.ts', 'bun test src/release-loop/checklist-evidence-run.test.ts'],
      ['eln check run desktop/COREFIX-48880', 'eln sim run desktop/COREFIX-48880'],
      ['eln check elan brd --scene BRD-DENY-LIST', 'eln sim elan brd --scene BRD-DENY-LIST'],
    ] as const;
    for (const [input, command] of liveForms) {
      let observed: unknown;
      try {
        const parsed = parseEvidenceRunCommand(input);
        if ('refused' in parsed) observed = parsed.refused;
        else {
          const child = spawnSync(process.execPath, [join(root, 'src/release-loop/checklist-evidence-remote-entry.ts'), 'run', 'cell', '0.4.27', 'host', 'hq', 'commit', ...parsed.argv], {
            cwd: repo, encoding: 'utf8', timeout: 60_000,
            env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
          });
          const marker = '__CHECKLIST_EVIDENCE_RECEIPT=';
          const line = child.stdout.split('\n').find((row) => row.startsWith(marker));
          const receipt = line ? JSON.parse(line.slice(marker.length)) : null;
          observed = { exit: child.status, command: receipt?.command ?? null, rc: receipt?.rc ?? null, error: child.status === 0 ? null : (child.stderr || String(child.error)).slice(-400) };
        }
      } catch (e) { observed = String(e); }
      const wanted = { exit: 0, command, rc: 0, error: null };
      if (JSON.stringify(observed) !== JSON.stringify(wanted)) for (const part of ['C1', 'E1', 'U1']) failures.push(`${part}: real remote entry ${input} expected ${JSON.stringify(wanted)}, observed ${JSON.stringify(observed)}`);
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
