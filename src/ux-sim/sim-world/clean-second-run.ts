// A scene that breaks off in the middle must put back what it opened, or the next one in the same process measures its leftovers.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from './types.js';

type Body = (ctx: SimWorldScenarioContext) => Promise<SimWorldScenarioOutcome>;
const BROKEN_OFF = 'the scene is broken off here on purpose';

/** Runs `body` whole, then broken off when it records `middle`, then whole again. `emptied`: the body removes its own folders, so a broken
 *  run must leave its universe empty. Only the first run writes to the recorder; the outcome of the others is one event. */
export async function wholeThenBrokenOffThenWhole(ctx: SimWorldScenarioContext, middle: string, body: Body, emptied = false): Promise<SimWorldScenarioOutcome> {
  const whole = await body(ctx);
  if (!whole.ok) return whole;
  const environment = () => JSON.stringify([process.cwd(), Object.entries(process.env).sort(([a], [b]) => a < b ? -1 : 1)]);
  const before = environment();
  const run = async (name: string, onEvent: (kind: string) => void) => {
    const universeRoot = join(ctx.universeRoot, name);
    mkdirSync(universeRoot);
    const recorder = Object.assign(Object.create(ctx.recorder), { event: (kind: string) => onEvent(kind) }) as typeof ctx.recorder;
    let outcome: SimWorldScenarioOutcome;
    try { outcome = await body({ ...ctx, universeRoot, recorder }); }
    catch (error) { outcome = simWorldFailure(String(error)); }
    return { outcome, left: readdirSync(universeRoot) };
  };
  let reached = false;
  const broken = await run('broken-off', kind => { if (kind === middle) { reached = true; throw new Error(BROKEN_OFF); } });
  if (!reached) return simWorldFailure(`no event ${middle}`, 'the scene never reached the place where it is broken off');
  if (broken.outcome.ok || !JSON.stringify(broken.outcome).includes(BROKEN_OFF)) return simWorldFailure(JSON.stringify(broken.outcome), 'a scene broken off in the middle did not end red for that reason');
  if (environment() !== before) return simWorldFailure('the environment or the working folder differs', 'a scene broken off in the middle did not put back what it opened');
  if (emptied && broken.left.length > 0) return simWorldFailure(broken.left.join(), 'a scene broken off in the middle left its folders behind');
  const again = await run('second-run', () => {});
  if (!again.outcome.ok) return simWorldFailure(again.outcome.diff, 'after a broken run the scene is not green again in the same process');
  if (environment() !== before) return simWorldFailure('the environment or the working folder differs', 'the second run did not put back what it opened');
  ctx.recorder.event('scene.second-run', { middle, broken: 'red', again: 'green' });
  return { ok: true };
}
