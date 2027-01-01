// CELLS-BRING-THEIR-PROOF — a fleet body hands in one assertion per row of its promise. Another company's brain now sees the whole scene
// it stands in, also for goals about money, secrets, deletion or customers, and a proof that shows less goes back while the body has its folder.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBodyWrap } from '../../../worker/body-wrap.js';
import { createTriage } from '../../../worker/triage.js';
import { guarded, readConditions, type DoneLine } from '../../../worker/wrap-author.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FILE = 'src/ux-sim/sim-world/fleet/list.ts';
const LINES: readonly DoneLine[] = [{ id: 'C1', text: 'The command prints the three rows of the file' }];
const CHECK = "if (printed !== 'a b c') return failure(printed);", PLANTED = "const printed = 'a b c';", REAL = 'const printed = await listCommand(file);';
/** What a body hands in: the line that decides everything stands 4,000 characters above the check. */
const sceneText = (first: string): string => `${first}\n${'// a long scene\n'.repeat(270)}${CHECK}\n`;
/** The other brain, as strict as its input lets it be: it can only object to what it is shown. */
const reader = (prompt: string): string => JSON.stringify([{ id: 'C1', easier: prompt.includes(PLANTED), why: 'the scene writes the rows itself' }]);

async function walk(root: string, name: string, goal: string, repaired: boolean, saveReport?: (report: string) => void) {
  const dir = join(root, name); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'self-check.json'), JSON.stringify({ conditions: { C1: { file: FILE, assert: CHECK } } }));
  let source = sceneText(PLANTED), asks = 0, delivered = 0; const told: string[] = [];
  const read = () => readConditions(dir, LINES, () => source);
  const six = createTriage({ id: 'LIST-COMMAND', goal, guarded: guarded(goal), lines: () => LINES, setLines: () => undefined, read, source: () => source, said: () => '', changed: () => true,
    keepsTests: () => true, passes: async () => false, green: async () => false, scenes: [], landed: () => null, missing: [], ask: async prompt => { asks++; return reader(prompt); } });
  const run = await runBodyWrap({ acts: ['continue', 'author'], record: () => undefined, rejudge: six.rejudge, triage: six.triage,
    // A repaired scene checks the same thing in other words, so its proof is a new one.
    repair: async (_refusal, ask) => { told.push(ask); if (repaired) { source = sceneText(REAL).replace(CHECK, `${CHECK} // from the product`); writeFileSync(join(dir, 'self-check.json'), JSON.stringify({ conditions: { C1: { file: FILE, assert: `${CHECK} // from the product` } } })); } return null; },
    step: async step => { if (step === 'check') return read().no; if (step === 'pr') delivered++; return null; } });
  saveReport?.(six.report());
  return { ok: run.ok, asks, delivered, told: told.map(t => t.includes('the scene writes the rows itself')) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELLS-BRING-THEIR-PROOF',
  title: 'A proof that shows less than its row goes back to the body before the change is delivered',
  async run(ctx) {
    let stubbornReport = '';
    const seen = {
      // The planted answer is far from the check: the body hears of it, repairs, and the new proof is read again.
      ordinary: await walk(ctx.universeRoot, 'ordinary', 'Make the list command.', true),
      // A goal about a payment is read as well.
      guarded: await walk(ctx.universeRoot, 'guarded', 'Show what a payment costs in the list command.', true),
      // It hears it once. A body that changes nothing is not stopped by a second word: the reviewer has the table.
      stubborn: await walk(ctx.universeRoot, 'stubborn', 'Show what a payment costs in the list command.', false, report => { stubbornReport = report; }),
    };
    ctx.recorder.event('proofs-read', { seen });
    if (!/^- C1 open: The command prints the three rows of the file(?:\s|$)/mu.test(stubbornReport)) {
      return simWorldFailure(`stubborn reviewer report: expected C1 open, observed ${JSON.stringify(stubbornReport)}`);
    }
    const want = { ordinary: { ok: true, asks: 2, delivered: 1, told: [true] }, guarded: { ok: true, asks: 1, delivered: 1, told: [true] }, stubborn: { ok: true, asks: 1, delivered: 1, told: [true] } };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : simWorldFailure(`every proof is read with its whole scene: expected ${JSON.stringify(want)}, observed ${JSON.stringify(seen)}`);
  },
}];
