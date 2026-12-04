// COPILOT-GOAL-CONDUCTOR slice 2 — `eln copilot run "<goal>" --dir <folder>` walks graphs/work/copilot-goal.yaml live and prints the
// event stream; `eln copilot events <run> [--follow]` replays / tails it (the eln TUI and the desktop copilot view read the same
// <stateRoot>/copilot/<run>/events.jsonl · schema 내부 문서 `COPILOT-GOAL-CONDUCTOR` §3).
import type { Command } from 'commander';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CopilotEvent } from '../copilot/events.js';

/** One readable line per event (the TUI and `--follow` print these; `--json` prints the raw event). */
export function copilotEventLine(e: CopilotEvent): string {
  switch (e.type) {
    case 'goal': return `▶ ${e.goal}  (${e.git ? 'git' : 'plain folder'} · ${e.mode} · ${e.workdir})`;
    case 'clarified': return `✓ done when: ${e.doneWhen.map((c) => c.kind === 'file' ? `${c.path}${c.contains ? ` ∋ «${c.contains}»` : ''}` : c.kind === 'command' ? `\`${c.argv.join(' ')}\`` : `judge: ${c.question}`).join(' · ')}`;
    case 'needs-you': return `✋ needs you${e.card ? ` (card ${e.card})` : ''}: ${e.questions.join(' · ') || e.why}`;
    case 'answered': return `↩ answered${e.card ? ` (card ${e.card})` : ''}`;
    case 'plan': return `☰ plan: ${e.parts.map((p) => `${p.id} ${p.title} [${p.kind}]${p.dependsOn.length ? ` ← ${p.dependsOn.join(',')}` : ''}`).join(' · ')}`;
    case 'part-assigned': return `→ ${e.part} on ${e.body} (${e.via}) try ${e.attempt} · ${e.reason}`;
    case 'pane-message': return `  ${e.direction === 'to' ? '⇢' : '⇠'} ${e.part}/${e.body} ${e.kind}: ${e.text.replace(/\s+/g, ' ').slice(0, 160)}`;
    case 'artifact-landed': return `  ◆ ${e.artifact.path} (${e.artifact.bytes} B · ${e.artifact.mime})${e.artifact.preview ? ` preview ${e.artifact.preview}` : ''}`;
    case 'receipt': return `  ▣ receipt ${e.receipt.part}/${e.receipt.body} ${e.receipt.ended} · +${e.receipt.diff.added.length} ~${e.receipt.diff.changed.length} -${e.receipt.diff.removed.length} · checks ${e.receipt.checks.filter((c) => c.ok).length}/${e.receipt.checks.length}`;
    case 'verify': return `${e.pass ? '✔' : '✘'} verify round ${e.round}: ${e.results.map((r) => `${r.check}${r.ok ? '✓' : `✗ ${r.detail}`}`).join(' · ')}`;
    case 'autopsy': return `⚕ autopsy ${e.parts.join(',')}: ${e.route}${e.cls ? ` (${e.cls})` : ''} → ${e.next}`;
    case 'done': return `■ ${e.verdict} · rounds ${e.rounds} · turns ${e.turns} · asks ${e.humanAsks} · ${e.artifacts.join(', ') || 'no artifacts'} — ${e.reason}`;
  }
}

export function registerCopilotCommands(program: Command): void {
  const cmd = program.command('copilot').description('Copilot goal conductor — one goal → done-when with receipts, any mix of bodies (Elanous · codex · claude · agy)');

  cmd.command('run <goal...>')
    .description('Run one goal to its done-when in a folder (git or plain). Prints the event stream; exit 0 = done · 3 = needs you · 1 = failed')
    .option('--dir <folder>', 'The folder the goal works in', '.')
    .option('--mode <mode>', 'Bodies allowed: auto · elanous · mixed (graphs/policies/copilot-goal.yaml modes)', 'auto')
    .option('--json', 'One JSON event per line')
    .action(async (words: string[], o: { dir: string; mode: string; json?: boolean }) => {
      const [{ loadCopilotPolicy }, { liveCopilotPorts }, { runCopilotGoal }, { effectiveInstanceRoot }] = await Promise.all([
        import('../copilot/goal.js'), import('../copilot/live.js'), import('../copilot/graph.js'), import('../instance/resolve.js')]);
      const workdir = resolve(o.dir);
      if (!existsSync(workdir) || !statSync(workdir).isDirectory()) { process.stderr.write(`copilot: ${workdir} is not a folder\n`); process.exitCode = 2; return; }
      const policy = loadCopilotPolicy();
      if (!policy.modes[o.mode]) { process.stderr.write(`copilot: unknown mode ${o.mode} — ${Object.keys(policy.modes).join(' · ')}\n`); process.exitCode = 2; return; }
      const stateRoot = effectiveInstanceRoot();
      const ac = new AbortController();
      const stop = (): void => ac.abort();
      process.once('SIGINT', stop);
      try {
        const out = await runCopilotGoal({ goal: words.join(' '), workdir, mode: o.mode }, liveCopilotPorts({ policy, stateRoot, signal: ac.signal }), {
          stateRoot, signal: ac.signal,
          onEvent: (e) => process.stdout.write(`${o.json ? JSON.stringify(e) : copilotEventLine(e)}\n`),
        });
        if (!o.json) process.stdout.write(`${out.summary}\nevents: ${out.eventsPath ?? '(none)'}\n`);
        process.exitCode = out.terminal === 'done' ? 0 : out.terminal === 'needs-you' ? 3 : 1;
      } finally { process.off('SIGINT', stop); }
    });

  cmd.command('events <run>')
    .description('Replay a copilot run\'s event stream (the same stream the desktop copilot view renders)')
    .option('--follow', 'Keep printing new events until the run ends')
    .option('--json', 'One JSON event per line')
    .action(async (run: string, o: { follow?: boolean; json?: boolean }) => {
      const [{ copilotEventsPath, readCopilotEvents }, { effectiveInstanceRoot }] = await Promise.all([import('../copilot/events.js'), import('../instance/resolve.js')]);
      const path = copilotEventsPath(effectiveInstanceRoot(), run);
      if (!existsSync(path)) { process.stderr.write(`copilot: no events for run ${run} (${path})\n`); process.exitCode = 2; return; }
      let seen = 0;
      for (;;) {
        const events = readCopilotEvents(path).filter((e) => e.seq > seen);
        for (const e of events) { process.stdout.write(`${o.json ? JSON.stringify(e) : copilotEventLine(e)}\n`); seen = e.seq; }
        if (!o.follow || events.some((e) => e.type === 'done')) return;
        await new Promise<void>((r) => setTimeout(r, 1000)); // not-policy: tail cadence
      }
    });
}
