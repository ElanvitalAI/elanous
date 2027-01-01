import { Command } from 'commander';
import { installHarnessCliCommand } from '../../../harness/harness-cli-command.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-2A45E10C5C2A5F9569F2-PROOF',
  title: 'Draft sweep prints the first gh error without a stack and exits non-zero',
  async run(ctx) {
    const originalExit = process.exitCode;
    const observations: Array<{ mode: string; lines: string[]; exit: number | string | undefined; calls: number }> = [];
    try {
      for (const mode of ['human', 'json'] as const) {
        let calls = 0;
        const lines: string[] = [];
        const program = new Command().exitOverride();
        installHarnessCliCommand(program, {
          registerSink: async () => {},
          resolveSurface: async () => 'harness',
          draftSweep: {
            repository: () => 'example/repo',
            write: (line) => lines.push(line),
            adapters: {
              listDrafts: async () => { calls++; throw new Error('gh: Command failed\n    at ChildProcess.exithandler (node:child_process:1:1)'); },
              listMerged: async () => [],
              getRunStatus: async () => undefined,
              listLiveBranches: async () => new Set<string>(),
              setLabels: async () => {},
              closeDraft: async () => {},
            },
          },
        });
        process.exitCode = 0;
        await program.parseAsync(['node', 'elanous', 'harness', 'drafts', 'sweep', ...(mode === 'json' ? ['--json'] : [])]);
        observations.push({ mode, lines, exit: process.exitCode, calls });
      }
    } finally {
      process.exitCode = originalExit;
    }
    ctx.recorder.event('draft-sweep-failure', { observations });
    const human = observations[0]!;
    const json = observations[1]!;
    let parsed: { complete?: unknown; error?: unknown; entries?: unknown };
    try { parsed = JSON.parse(json.lines[0] ?? ''); }
    catch { return simWorldFailure(JSON.stringify(observations), 'JSON output must be valid'); }
    if (human.calls !== 1 || human.exit !== 1 || human.lines.length !== 2 ||
        human.lines[0] !== 'draft sweep example/repo: incomplete (gh: Command failed) · dry-run' ||
        human.lines[1] !== 'gh: Command failed' || json.calls !== 1 || json.exit !== 1 ||
        json.lines.length !== 1 || parsed.complete !== false || parsed.error !== 'gh: Command failed' ||
        !Array.isArray(parsed.entries) || parsed.entries.length !== 0 || json.lines[0]!.includes('ChildProcess')) {
      return simWorldFailure(JSON.stringify(observations), 'failure must remain incomplete, print the first line without a stack, and exit 1');
    }
    return { ok: true };
  },
}];
