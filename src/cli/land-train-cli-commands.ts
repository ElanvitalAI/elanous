import type { Command } from 'commander';

export const prsOf = (args: readonly string[]): number[] => {
  const prs = args.map((a) => Number(a.replace(/^#/, '')));
  if (!prs.length || prs.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Error('PR numbers required (eln land train run 123 456 …)');
  return [...new Set(prs)];
};

export function registerLandTrainPlanCommand(train: Command): void {
  train.command('plan').argument('<prs...>').option('--json').description('the trains these PRs would form (reads only)')
    .action(async (args: string[], o: { json?: boolean }) => {
      try {
        const { parseLandTrainPolicy, composeTrain, carRisk } = await import('../land-graph/train/plan.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const { cars, skipped } = await live.resolveCars(prsOf(args));
        const trains: { cars: { pr: number; p: number }[]; pGreen: number; deferred: unknown[] }[] = [];
        let rest = cars;
        while (rest.length) {
          const t = composeTrain(rest, policy);
          trains.push({ cars: t.train.map((c) => ({ pr: c.pr, p: carRisk(c, policy) })), pGreen: t.pGreen, deferred: t.deferred });
          const aboard = new Set(t.train.map((c) => c.pr));
          rest = rest.filter((c) => !aboard.has(c.pr));
        }
        console.log(o.json ? JSON.stringify({ trains, skipped }) : [
          ...trains.map((t, i) => `train ${i + 1} · Π p ${t.pGreen} · ${t.cars.map((c) => `#${c.pr}(${c.p})`).join(' ')}`),
          ...skipped.map((s) => `skip #${s.pr} · ${s.why}`)].join('\n'));
      } catch (e) { console.error(`land train plan: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
