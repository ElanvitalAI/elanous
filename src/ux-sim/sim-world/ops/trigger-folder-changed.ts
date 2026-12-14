import { appendFileSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, renameSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../../graph-runner/runner.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const policy = new URL('../../worlds/packs/ops/trigger-folder-changed.yaml', import.meta.url);

export async function folderDispatches(stateRoot: string): Promise<number[]> {
  const { fixture, graph } = parse(readFileSync(policy, 'utf8'));
  const declaration = join(stateRoot, fixture.declaration);
  writeFileSync(join(stateRoot, fixture.recipeFile), "{}");
  writeFileSync(declaration, JSON.stringify(graph));
  const decl = readTriggerDecl(declaration, stateRoot);
  let db = openTriggerRegistry(stateRoot);
  try {
    let clock = new Date(fixture.clock);
    const now = () => clock;
    const probes = { ...defaultConditionProbes(), now };
    const { row } = registerTrigger(db, decl, { now: clock });
    if (row.stage !== 'live') throw new Error(`expected live registration, got ${row.stage}`);
    const match = join(stateRoot, fixture.match);
    const ignore = join(stateRoot, fixture.ignore);
    const outside = join(stateRoot, fixture.outside);
    const receipt = join(stateRoot, fixture.receipt);
    for (const file of [match, ignore, outside]) mkdirSync(dirname(file), { recursive: true });
    writeFileSync(match, 'preexisting');
    let runs = 0;
    const tick = async (expectedEvent?: string) => {
      const events = await tickTriggers(db, {
        now, probes, vars: { stateRoot, seatState: stateRoot },
        runGraph: async (_row, input, runId) => {
          const result = await runGraph(declaration, { input, runId, quiet: true, deps: { root: stateRoot } });
          if (result.status === 'done') {
            appendFileSync(receipt, 'done\n');
            runs++;
          }
          return { status: result.status, runId };
        },
        scheduleAction: async () => { throw new Error('unexpected legacy schedule action'); },
        postCard: async () => { throw new Error('unexpected card'); },
      });
      const relevant = events.find(e => e.event === 'condition-error' || e.event === 'retry-scheduled');
      if (relevant && relevant.event !== expectedEvent) throw new Error(relevant.detail);
      if (expectedEvent && !events.some(e => e.event === expectedEvent)) {
        throw new Error(`Expected trigger event: ${expectedEvent}`);
      }
      clock = new Date(clock.getTime() + fixture.tickMs);
      return runs;
    };
    const baseline = await tick();
    writeFileSync(ignore, 'ignored');
    writeFileSync(outside, 'ignored');
    const noise = await tick();
    symlinkSync('missing.json', join(dirname(match), 'dangling.json'));
    for (let i = 0; i < fixture.burst; i++) writeFileSync(match, String(i));
    const burst = await tick();
    const quiet = await tick();
    unlinkSync(match);
    const removal = await tick('cooldown-held');
    db.close();
    db = openTriggerRegistry(stateRoot);
    const inbox = join(stateRoot, 'inbox');
    const offline = join(stateRoot, 'offline');
    renameSync(inbox, offline);
    const unavailable = await tick('condition-error');
    renameSync(offline, inbox);
    const recovered = await tick();
    const unchanged = await tick();
    const fires = listFires(db, row.graphId);
    if (fires.length !== 2 || fires.some(fire =>
      fire.cause !== 'predicate' || fire.reason !== `condition: ${inbox} (**/*.json): matching files changed`
    )) throw new Error(`Unexpected folder change fire ledger: ${JSON.stringify(fires)}`);
    return [baseline, noise, burst, quiet, removal, unavailable, recovered, unchanged];
  } finally {
    db.close();
  }
}

const expected = [0, 0, 1, 1, 1, 1, 2, 2];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIGGER-FOLDER-CHANGED',
  title: 'Matching file writes coalesce into one live trigger dispatch',
  async run(ctx) {
    const actual = await folderDispatches(ctx.universeRoot);
    ctx.recorder.event('folder.dispatch-counts', { actual });
    return String(actual) === String(expected) ? { ok: true }
      : { ok: false, diff: `Dispatch counts: expected ${expected}, observed ${actual}` };
  },
}];
