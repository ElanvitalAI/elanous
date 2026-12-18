import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-DOCTOR-VISIT-GATE-ENV',
  title: 'A refused doctor visit is not reported as recorded',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'run-ledger');
    mkdirSync(dir, { recursive: true });
    const id = 'run-1a2b3c4d-0000-4000-8000-000000000001';
    const file = join(dir, `${id}.jsonl`);
    const before = `${JSON.stringify({ timestamp: new Date().toISOString(), runId: id, event: 'start', data: {} })}\n`;
    writeFileSync(file, before);
    const prior = process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS;
    const priorTest = process.env.ELANOUS_SIM_UNIVERSE;
    process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS = dir;
    process.env.ELANOUS_SIM_UNIVERSE = '1';
    const output: string[] = [];
    const codes: number[] = [];
    try {
      const program = new Command();
      registerDoctorCommand(program, { doctorVisitLedgerDir: dir, doctorVisitIncidentRoot: null,
        out: { log: (line: string) => { output.push(line); } }, setExitCode: (code: number) => { codes.push(code); } });
      await program.parseAsync(['doctor', 'visit', id, '--from', 'child', '--symptom', 'oom', '--json'], { from: 'user' });
      const result = JSON.parse(output.at(-1) ?? '{}');
      const ok = result.status === 'rejected' && result.reason.includes('run-ledger-write-refused') && codes.join() === '1' && readFileSync(file, 'utf8') === before;
      ctx.recorder.event('doctor-visit-refused', { result, codes });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ result, codes }) };
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS; else process.env.ELANOUS_TEST_GUARD_EXTRA_OPS_ROOTS = prior;
      if (priorTest === undefined) delete process.env.ELANOUS_SIM_UNIVERSE; else process.env.ELANOUS_SIM_UNIVERSE = priorTest;
    }
  },
}];
