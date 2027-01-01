// `eln recipe …` — the recipe book (graphs/recipes/*.yaml · src/kit/recipe-book · 대표 11-30 18:3x «스스로 참조가 가능하도록»).
//   find <signal|word…> [--json]   the recipes for a signal (pulse constraint · top-blocker kind · anomaly rule · incident key ·
//                                  status-board state · ledger/log text) or words — best first
//   show <id> [--json]             one recipe card: signals · check · device · manual · owner · lesson · source
//   list [--state <s>] [--json]    every recipe, one line each (--state present|pending|missing)
//   lint                           schema check of the book (exit 1 on any error)
import type { Command } from 'commander';

export function registerRecipeCommands(program: Command, trace?: { root: string; write: (text: string) => void }): void {
  const recipe = program.command('recipe').description('Recipe book — signal → check → device → manual fix (graphs/recipes · read only)');
  recipe.command('check-signature').description('Is the recipe on stdin signed on this computer? Answers {"signed":true|false} and never the key')
    .action(async () => {
      try {
        const { isatty } = await import('node:tty');
        if (isatty(0)) throw new Error('terminal');
        const { readStdin } = await import('./secret-site-cli.js');
        const { parseRecipe, recipeSigningKey } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
        const stored: unknown = JSON.parse(await readStdin());
        console.log(JSON.stringify({ signed: parseRecipe(stored, await recipeSigningKey(false)) !== null }));
      } catch {
        console.error('recipe check-signature failed');
        process.exitCode = 1;
      }
    });
  recipe.command('repair-step').description('Re-infer only the failed step of a signed recipe from a page snapshot and return a signed revision')
    .action(async () => {
      try {
        const { isatty } = await import('node:tty');
        if (isatty(0)) throw new Error('terminal');
        const { readStdin } = await import('./secret-site-cli.js');
        const { recipeSigningKey } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
        const { repairSignedRecipeStep } = await import('../graph-runner/capability-providers/signed-recipe-repair.js');
        const input = JSON.parse(await readStdin()) as { recipe?: unknown; failedStep?: unknown; snapshot?: unknown };
        const repaired = await repairSignedRecipeStep(
          input.recipe,
          typeof input.failedStep === 'number' ? input.failedStep : -1,
          input.snapshot,
          await recipeSigningKey(false),
        );
        if (!repaired) throw new Error('repair failed');
        console.log(JSON.stringify(repaired));
      } catch {
        console.error('recipe repair-step failed');
        process.exitCode = 1;
      }
    });
  recipe.command('helpdesk').description('Run a signed office helpdesk recipe; JSON request on stdin')
    .action(async () => {
      const { runHelpdesk } = await import('../office-helpdesk/entry.js');
      const { getElanousConfigDir } = await import('../elanous-config-dir.js');
      const { recipeSigningKey } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
      const { readFileSync } = await import('node:fs');
      console.log(JSON.stringify(await runHelpdesk(JSON.parse(readFileSync(0, 'utf8')), {
        root: getElanousConfigDir(), signingKey: await recipeSigningKey(false),
      })));
    });
  recipe.command('win-demo').description('Record a Windows UIA demonstration from JSON on stdin; frame pixels are RGBA byte arrays')
    .action(async () => {
      const { recordWindowsHumanDemo } = await import('../rtcu/win-human-demo.js');
      const { getElanousConfigDir } = await import('../elanous-config-dir.js');
      const { recipeSigningKey } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
      const { readFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { attachComputerUseSupervisor } = await import('../graph-runner/capability-providers/computer-use-supervisor.js');
      const { getSecretAsync } = await import('../nexus/config/secrets/index.js');
      const { randomUUID } = await import('node:crypto');
      const { looksIrreversible } = await import('../rtcu/recipe-renames.js');
      const signingKey = await recipeSigningKey(true);
      if (!signingKey) throw new Error('Recipe signing key unavailable');
      const input = JSON.parse(readFileSync(0, 'utf8'));
      const root = getElanousConfigDir();
      const supervisor = attachComputerUseSupervisor({ graphId: input.targetApp, nodeId: input.goal, runId: randomUUID(),
        goal: input.goal, targetApp: input.targetApp, irreversible: [] }, { stateRoot: root });
      const preflight = supervisor.preflight();
      const result = await recordWindowsHumanDemo(input, {
        dir: join(root, 'recipes', 'win-demo'), signingKey,
        resolveVault: handle => getSecretAsync(handle.slice('vault://demo/'.length)),
        verdict: (event, frameSha256) => {
          if (preflight) return 'block';
          if (event.kind !== 'click' && event.kind !== 'type') return 'block';
          if (event.frame?.app !== input.targetApp) return 'block';
          // A click that cannot be taken back is never written into a recipe that could press it again.
          if (looksIrreversible(event.kind, String(event.target?.name ?? ''), [String(event.frame?.title ?? '')])) return 'needs-human';
          supervisor.frame(event.seq, frameSha256);
          const stop = supervisor.command({ line: `${event.kind} ${event.target?.name ?? ''}`, frame_seq: event.seq });
          if (stop) return stop.kind === 'unclassifiable' || stop.kind === 'out-of-target' ? 'block' : 'needs-human';
          return event.kind === 'click' || event.kind === 'type' ? 'allow' : 'block';
        },
      });
      supervisor.close(result.status);
      console.log(JSON.stringify(result));
    });
  recipe.command('trace <run-id>').description('Trace screen actions, recipe replay, Weave Play and video by run ID')
    .action(async (run: string) => {
      const { renderRunTrace } = await import('../rtcu/run-trace.js');
      (trace?.write ?? console.log)(renderRunTrace(run, trace?.root));
    });
  recipe.command('find <query...>').description('Recipes for a signal or words, best first').option('--json')
    .action(async (query: string[], o: { json?: boolean }) => {
      const k = await import('../kit/recipe-book/index.js');
      const hits = k.findRecipes(k.readRecipeBook(), query.join(' '));
      if (o.json) { console.log(JSON.stringify(hits.map(h => ({ id: h.recipe.id, score: h.score, why: h.why, recipe: h.recipe })))); return; }
      if (!hits.length) { console.log(`레시피 없음: «${query.join(' ')}» — 새 꼴이면 graphs/recipes/<L-ID>.yaml 한 장`); process.exitCode = 3; return; }
      for (const h of hits.slice(0, 8)) console.log(`${k.recipeLine(h.recipe)}  [${h.why}]`);
    });
  recipe.command('show <id>').description('One recipe card').option('--json')
    .action(async (id: string, o: { json?: boolean }) => {
      const k = await import('../kit/recipe-book/index.js');
      const r = k.readRecipeBook().recipes.find(x => x.id === id.toUpperCase());
      if (!r) { console.error(`recipe ${id}: none — eln recipe find ${id}`); process.exitCode = 3; return; }
      console.log(o.json ? JSON.stringify(r) : k.renderRecipe(r));
    });
  recipe.command('list').description('Every recipe, one line each').option('--state <s>', 'present | pending | missing').option('--json')
    .action(async (o: { state?: string; json?: boolean }) => {
      const k = await import('../kit/recipe-book/index.js');
      const rs = k.readRecipeBook().recipes.filter(r => !o.state || r.device.state === o.state);
      if (o.json) { console.log(JSON.stringify(rs)); return; }
      for (const r of rs) console.log(k.recipeLine(r));
      const by = (s: string) => rs.filter(r => r.device.state === s).length;
      console.log(`— ${rs.length} recipes · 장치 있음 ${by('present')} · 착지 전 ${by('pending')} · 장치 없음 ${by('missing')}`);
    });
  recipe.command('lint').description('Schema check of the book (exit 1 on any error)')
    .action(async () => {
      const k = await import('../kit/recipe-book/index.js');
      const b = k.readRecipeBook();
      for (const e of b.errors) console.log(`✗ ${e}`);
      console.log(`${b.recipes.length} recipes · ${b.errors.length} errors (${b.dir})`);
      if (b.errors.length) process.exitCode = 1;
    });
}
