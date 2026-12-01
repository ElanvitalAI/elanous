// SIM-WORLD toolbatch · DISPATCH-REGISTRY-ONE (0.4.4 P1 · WORKER-UNIFY §6-5):
// Proves Next TUI REPL (RunShell · Agent · ElsControl) and skills runner tool calls all enter through the ONE
// ToolRuntime registry door (`dispatchThroughToolDoor`), leaving exactly one `tool-runtime.dispatch invoked` audit
// line per call across both normal and refusal boundaries (no double counting, zero direct un-audited dispatch).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { buildReplTools } from '../../../repl/index.js';
import { dispatchSkillToolThroughRegistry } from '../../../skills/runner.js';
import type { ToolDoorHandler } from '../../../tool-runtime/registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function audited(
  name: string,
  run: () => Promise<unknown>,
): Promise<{ result: unknown; lines: Array<Record<string, unknown>> }> {
  const lines: Array<Record<string, unknown>> = [];
  const original = debug.log;
  (debug as { log: typeof debug.log }).log = ((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'tool-runtime.dispatch' && event === 'invoked' && data?.requested === name) {
      lines.push(data);
    }
  }) as typeof debug.log;
  try {
    return { result: await run(), lines };
  } finally {
    (debug as { log: typeof debug.log }).log = original;
  }
}

async function runDispatchRegistryOne(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prevSocket = process.env.ELANOUS_ELS_SOCKET;
  try {
    // 1) Next TUI REPL: RunShell normal + refusal, Agent refusal, ElsControl refusal — 1 audit line each.
    // Set ELANOUS_ELS_SOCKET before buildReplTools so ElsControl is registered on the REPL table.
    process.env.ELANOUS_ELS_SOCKET = join(ctx.universeRoot, `els-unreachable-${ctx.seed}.sock`);
    const tools = buildReplTools({ nextTui: true, sessionId: `dro-${ctx.engine}-s${ctx.seed}` });

    const runShellOk = await audited('RunShell', () =>
      tools.dispatch('RunShell', {
        script: [{ id: 'grep', command: ['git', 'grep', '-c', 'DISPATCH-REGISTRY-ONE', '--', 'docs/conductor/WORKER-UNIFY.md'] }],
      }),
    );
    const runShellDenied = await audited('RunShell', () =>
      tools.dispatch('RunShell', { script: [{ id: 'blocked', command: ['eln', 'memory', 'index'] }] }),
    );
    if (
      (runShellOk.result as { outcome?: string })?.outcome !== 'exit'
      || runShellOk.lines.length !== 1
      || runShellOk.lines[0]?.scope !== 'repl'
      || runShellOk.lines[0]?.route !== 'table'
      || (runShellDenied.result as { outcome?: string })?.outcome !== 'denied'
      || runShellDenied.lines.length !== 1
      || runShellDenied.lines[0]?.scope !== 'repl'
    ) {
      return fail('repl-runshell-audit-mismatch', { runShellOk, runShellDenied });
    }

    const agentRefused = await audited('Agent', () => tools.dispatch('Agent', {}));
    if (
      !/error|prompt|required/iu.test(JSON.stringify(agentRefused.result))
      || agentRefused.lines.length !== 1
      || agentRefused.lines[0]?.scope !== 'repl'
      || agentRefused.lines[0]?.route !== 'fallback'
    ) {
      return fail('repl-agent-audit-mismatch', agentRefused);
    }

    const elsRefused = await audited('ElsControl', () => tools.dispatch('ElsControl', { action: 'read', pane: 'missing' }));
    let elsParsed: Record<string, unknown> | null = null;
    try { elsParsed = JSON.parse(String(elsRefused.result)) as Record<string, unknown>; } catch { elsParsed = null; }
    if (
      elsParsed?.tool !== 'ElsControl'
      || elsParsed?.allowed !== false
      || elsRefused.lines.length !== 1
      || elsRefused.lines[0]?.scope !== 'repl'
      || elsRefused.lines[0]?.route !== 'table'
    ) {
      return fail('repl-elscontrol-audit-mismatch', { elsParsed, elsRefused });
    }

    // 2) Skills runner door: normal alias call (`read_file` -> `Read`) + refusal (unknown tool) — 1 audit line each.
    const skillTable = new Map<string, ToolDoorHandler>([
      ['Read', async (args) => ({ ok: true, echoed: args.file_path ?? null })],
    ]);
    const skillOk = await audited('Read', () =>
      dispatchSkillToolThroughRegistry({
        table: skillTable,
        name: 'read_file',
        args: { file_path: 'README.md' },
        exposedToolNames: ['Read', 'Bash'],
      }),
    );
    const skillRefused = await audited('UnknownTool', () =>
      dispatchSkillToolThroughRegistry({
        table: skillTable,
        name: 'UnknownTool',
        args: {},
        exposedToolNames: ['Read', 'Bash'],
      }),
    );
    if (
      (skillOk.result as { ok?: boolean })?.ok !== true
      || skillOk.lines.length !== 1
      || skillOk.lines[0]?.scope !== 'skills'
      || skillOk.lines[0]?.surface !== 'skill'
      || skillOk.lines[0]?.route !== 'table'
      || !String((skillRefused.result as { error?: string })?.error ?? '').includes('not available')
      || skillRefused.lines.length !== 1
      || skillRefused.lines[0]?.scope !== 'skills'
      || skillRefused.lines[0]?.route !== 'fallback'
    ) {
      return fail('skills-door-audit-mismatch', { skillOk, skillRefused });
    }

    // 3) Static source check: REPL and skills runner both route through the registry door.
    const replSrc = readFileSync(join(REPO_ROOT, 'src/repl/index.ts'), 'utf8');
    const skillsSrc = readFileSync(join(REPO_ROOT, 'src/skills/runner.ts'), 'utf8');
    if (!replSrc.includes('dispatchThroughToolDoor') || !skillsSrc.includes('dispatchSkillToolThroughRegistry') || !skillsSrc.includes('dispatchThroughToolDoor')) {
      return fail('registry-door-wiring-missing', {
        replWired: replSrc.includes('dispatchThroughToolDoor'),
        skillsWired: skillsSrc.includes('dispatchSkillToolThroughRegistry'),
      });
    }

    ctx.recorder.event('dispatch-registry-one', {
      seed: ctx.seed,
      engine: ctx.engine,
      replAuditCounts: {
        runShellOk: runShellOk.lines.length,
        runShellDenied: runShellDenied.lines.length,
        agentRefused: agentRefused.lines.length,
        elsRefused: elsRefused.lines.length,
      },
      skillsAuditCounts: {
        skillOk: skillOk.lines.length,
        skillRefused: skillRefused.lines.length,
      },
    });
    return { ok: true };
  } finally {
    if (prevSocket === undefined) delete process.env.ELANOUS_ELS_SOCKET;
    else process.env.ELANOUS_ELS_SOCKET = prevSocket;
  }
}

const dispatchRegistryOneScenario: SimWorldScenario = {
  id: 'DISPATCH-REGISTRY-ONE',
  title: 'Next TUI REPL (RunShell/Agent/ElsControl) and skills runner route normal and refusal calls through the single ToolRuntime registry door with 1 audit line each',
  run: runDispatchRegistryOne,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [dispatchRegistryOneScenario];
