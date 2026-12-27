// A separate clock process for the clash scene's concurrent collection check.
import { finisherDesk } from '../../../land-graph/finisher-desk.js';
import { acquireLock } from '../../../land-graph/land-graph.js';
import { finisherCandidates } from '../../../land-graph/finisher-desk.js';
import { returnHeadMove } from '../../../land-graph/smart-merge/head-move.js';
import { HEAD_MOVE_LOCK, tickHeadMoves } from '../../../land-graph/smart-merge/head-move-clock.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { kinds } from './train-desk.js';

const { root, repo, now } = JSON.parse(process.argv[2]!) as { root: string; repo: string; now: number };
const store = fileDeskStore(`${root}/gate-desk`, () => now);
const desk = finisherDesk(store, kinds, () => now, root, repo);
if (process.argv[3] === 'cut') {
  if (!acquireLock(root, now, undefined, HEAD_MOVE_LOCK)) throw Error('clock lock unavailable');
  const job = desk.collectHeadMoves!()[0]!;
  returnHeadMove(root, finisherCandidates(job)[0]!.pr, Number(job.params.observed), now);
  process.exit(73); // interruption after the durable row, before acknowledgement or lock release
}
const result = await tickHeadMoves({ mode: 'live', stateRoot: root, now: () => new Date(now), finisherDesk: desk } as never,
  { prs: () => null, main: () => null, headAt: () => null, load5: () => 0, finish: async () => { throw Error('a return is not an answer'); } } as never);
console.log(JSON.stringify(result));
