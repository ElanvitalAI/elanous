// Offload entry: inputs are immutable objects in the check server's temporary clone.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PrInfo } from '../land-graph.js';
import { NO_BRAIN_ROAD } from './head-move-receipt.js';
import { resolveStaticLeaseCopy, StaticLeaseExpiredError } from '../../secret/static-lease-consumer.js';
import { prodInstanceRoot, userHomeDir } from '../../instance/resolve.js';

class BrainKeyRejected extends Error {}
const root = mkdtempSync(join(tmpdir(), 'head-move-remote-'));
const ownState = process.env.ELANOUS_STATE_DIR;
process.env.ELANOUS_STATE_DIR = root;
process.env.ELANOUS_CONFIG_DIR = root;
if (process.platform === 'linux') try { // an earlier run that was cut off left its folder here
  const [{ clearEndedHeadMoves }, { withoutRunState }, { endedRunFiles }] = await Promise.all([import('../../worker/leftover-copies.js'), import('../../worker/ended-run-state.js'), import('../../worker/capsule-workspace-gc.js')]);
  clearEndedHeadMoves((copy, ignored) => withoutRunState(copy, undefined, ignored, endedRunFiles()), Date.now(), { tmp: [tmpdir()] });
} catch (e) { console.error(`earlier merge folders were not looked at: ${String(e)}`); }
try {
  const { pr, main, green } = JSON.parse(process.argv[2] ?? '') as { pr: PrInfo; main: string; green: boolean }; // not-policy: first script argument
  if (!pr?.headRef || !/^[0-9a-f]{40}$/u.test(pr.head) || !/^[0-9a-f]{40}$/u.test(main)) throw Error('invalid pinned input');
  // Check the server's own lease before entering the graph; never print lease metadata.
  if (!process.env.ELANOUS_KEEP_ENV_KEYS) {
    try {
      const name = 'elanous_brain_relay_token';
      resolveStaticLeaseCopy(name, { roots: [ownState, prodInstanceRoot()].filter((x): x is string => !!x),
        cacheFilePath: resolve(process.env.ELANOUS_KEY_CACHE_DIR?.trim() || join(userHomeDir(), '.cache'), name), log: () => {} });
    } catch (e) {
      if (!(e instanceof StaticLeaseExpiredError)) throw e;
      console.log(JSON.stringify({ rejection: 'brain-key-unavailable', disposition: NO_BRAIN_ROAD, outcome: NO_BRAIN_ROAD }));
      process.exitCode = 75;
      throw new BrainKeyRejected();
    }
  }
  const sm = await import('./live.js');
  const { runSmartMergeGraph } = await import('./body.js');
  const policy = sm.loadSmartMergeGraphPolicy();
  const { serverBrains } = await import('./server-brains.js');
  const brains = serverBrains(policy, ownState, process.env, undefined, pr.number);
  const { testsBeforeMerge, testsOnThisHost, typesOnThisHost } = await import('./tests-here.js');
  const cards: unknown[] = [], lessons: unknown[] = [], handoffs: unknown[] = [], turns: unknown[] = [];
  let interrupted = false;
  const runTests = testsOnThisHost(process.cwd(), root);
  const keepTurns = process.env.ELANOUS_CLASH_KEEP_TURNS === '1'; // a replay reads what each brain was shown and wrote; the line itself keeps none
  const env = { ...sm.liveEnv(process.cwd(), root), expectedHead: pr.head, pinnedMain: main, pushToPr: false, deltaChecks: green };
  const live = sm.liveBoundaries({ repo: process.cwd(), stateRoot: root, by: policy.card.ownerFallback, focusedHosts: [],
    resolvePr: async () => ({ ok: true, pr: pr.number, head: pr.head, branch: pr.headRef!, body: pr.body ?? '' }) }, policy);
  const result = await runSmartMergeGraph(pr.number, env, { ...live, brain: brains.brain, brainAway: brains.away, testsBefore: testsBeforeMerge(process.cwd(), root), secondRead: brains.secondRead, namedLines: brains.namedLines, coveredLine: brains.coveredLine, fixup: brains.fixup, intent: undefined, ...(keepTurns ? { turn: (t: unknown) => { turns.push(t); } } : {}), testsHere: o => { const r = runTests(o); if (r.unmeasured && r.why.startsWith('not measured:')) { interrupted = true; throw Error(r.why); } return r; }, typesHere: typesOnThisHost(process.cwd(), root),
    card: c => { cards.push(c); }, lesson: l => { lessons.push(l); }, handoff: h => { handoffs.push(h); } }, policy, { root });
  await brains.close();
  const receipt = result.receiptPath ? JSON.parse(readFileSync(result.receiptPath, 'utf8')) : null;
  // Nobody was asked, so nothing is known about this clash: another server gets it, and no card calls for a hand.
  if (interrupted) { console.log(JSON.stringify({ outcome: 'not-measured' })); process.exitCode = 75; }
  else if (brains.noRoad() && result.outcome !== 'merged') { console.log(JSON.stringify({ disposition: NO_BRAIN_ROAD, outcome: NO_BRAIN_ROAD })); process.exitCode = 75; } // not-policy: EX_TEMPFAIL
  else console.log(JSON.stringify({ result, receipt, cards, lessons, handoffs, ...(brains.notes().length ? { brains: brains.notes() } : {}), ...(keepTurns ? { turns } : {}) }));
} catch (e) {
  if (!(e instanceof BrainKeyRejected)) {
    if (String(e).includes('not measured:')) { console.log(JSON.stringify({ outcome: 'not-measured' })); process.exitCode = 75; }
    else console.log(JSON.stringify({ error: String(e) }));
  }
} finally { rmSync(root, { recursive: true, force: true }); }
