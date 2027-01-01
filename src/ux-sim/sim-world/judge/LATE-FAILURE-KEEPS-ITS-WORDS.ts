import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveMainThreadDeps, mainThreadRunBash, subThreadLedgerPath } from '../../../graph-runner/main-thread.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../../../harness/harness-stop.js';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** S: 12-29 02:09 — a landing touched the ledger at the moment the judge checked its read, and the whole round ended. The graph kept only «no reason».
 *  Ask: such a moment costs a second read, not the round; a ledger that never holds still is refused; and a run that ends with a failure after its
 *  graph went on leaves its last words, without secrets. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LATE-FAILURE-KEEPS-ITS-WORDS',
  title: 'A landing during the read does not end a judge round, and a round that fails leaves its last words',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'late-failure'); mkdirSync(root, { recursive: true });
    const file = join(root, 'ledger.jsonl'), head = 'a'.repeat(40), size = () => statSync(file).size;
    writeFileSync(file, [1, 2, 3].map(pr => `${JSON.stringify({ event: 'landed', pr, head, at: '2026-12-29T00:00:00Z' })}\n`).join(''));
    // The product parses each row it reads. Here somebody touches the file while the first `times` reads run: its time moves, its size does not.
    const parse = JSON.parse, before = size();
    const read = (times: number): string => {
      let touched = 0;
      JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
        const row = parse(text, reviver) as { pr?: number };
        if (row.pr === 1 && touched < times) { touched++; const at = new Date(Date.now() + touched * 1000); utimesSync(file, at, at); }
        return row;
      }) as typeof JSON.parse;
      try { const index = indexLandLedger(file); return `${touched} touched, ${index.rows().length} rows, ${index.landedHead(3) === head}`; }
      catch (error) { return `${touched} touched, ${String(error).includes('changed during read') ? 'refused' : String(error)}`; }
      finally { JSON.parse = parse; indexLandLedger(join(root, 'none.jsonl')); }
    };
    const once = read(1), always = read(99);

    const graphId = ctx.scenarioId.toLowerCase(), nodeId = ['tick'][0]!;
    const run = async (runId: string, body: string, budgetMs: number) => mainThreadRunBash({ root, graphId, nodeId, runId, spec: { budgetMs, subTimeoutMs: 20_000 },
      deps: { ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), pollMs: 20 } })(body, {});
    const verdicts = () => readFileSync(subThreadLedgerPath(root), 'utf8').trim().split('\n').map(line => parse(line) as { verdict: string; words?: string });
    const until = async (ready: () => boolean) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise(done => setTimeout(done, 25)); };
    const receipt = join(root, 'graph-subthreads', graphId, 'tick/exit'), there = () => { try { return !!statSync(receipt); } catch { return false; } };
    // The shape of the judge's own command: a failure is an outcome, the exit code is 0.
    await run('r1', `sleep 1; echo 'the ledger changed, password=hunter2hunter2' >&2; echo '{"outcome":"fail"}'`, 100);
    await until(there); await run('r2', 'true', 100);
    await run('r3', `echo 'only a warning' >&2; echo '{"outcome":"ok"}'`, 10_000);
    const [, late, good] = verdicts();
    const seen = { once, always, sameSize: size() === before, late, good };
    ctx.recorder.event('judge.late-failure', seen);
    return once === '1 touched, 3 rows, true' && always === '3 touched, refused' && seen.sameSize && late?.verdict === 'consumed-late'
      && !!late.words?.includes('the ledger changed') && !late.words.includes('hunter2') && good?.verdict === 'inline-done' && good.words === undefined ? { ok: true }
      : simWorldFailure('a touched ledger ended the read, or a failed run left no words', JSON.stringify(seen));
  },
}];
