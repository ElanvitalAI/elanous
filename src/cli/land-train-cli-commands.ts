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
        const resolved = await live.resolveCars(prsOf(args));
        // LAND-TRAIN-DIAG-SHARED-JUDGE: a car the intake refuses (culprit · receipt predates departure · repeat-cap) is not a car here
        const blockedBy = live.diagnoseIntakeBlocks(resolved.cars, live.livePaths(), policy.intake.greenReadmitCap);
        const cars = resolved.cars.filter((c) => !blockedBy.has(c.pr));
        const blocked = [...blockedBy].map(([pr, why]) => ({ pr, why }));
        const skipped = resolved.skipped;
        const trains: { cars: { pr: number; p: number }[]; pGreen: number; deferred: unknown[] }[] = [];
        let rest = cars;
        while (rest.length) {
          const t = composeTrain(rest, policy);
          trains.push({ cars: t.train.map((c) => ({ pr: c.pr, p: carRisk(c, policy) })), pGreen: t.pGreen, deferred: t.deferred });
          const aboard = new Set(t.train.map((c) => c.pr));
          rest = rest.filter((c) => !aboard.has(c.pr));
        }
        console.log(o.json ? JSON.stringify({ trains, blocked, skipped }) : [
          ...trains.map((t, i) => `train ${i + 1} · Π p ${t.pGreen} · ${t.cars.map((c) => `#${c.pr}(${c.p})`).join(' ')}`),
          ...blocked.map((b) => `blocked #${b.pr} · ${b.why}`),
          ...skipped.map((s) => `skip #${s.pr} · ${s.why}`)].join('\n'));
      } catch (e) { console.error(`land train plan: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
