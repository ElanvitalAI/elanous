// REPAIR-NO-ROOM-NOT-COUNTED (0.4.25 P0). Since 12-18, 79 repair launches were refused because no host had room. Each one counted toward
// the six refusals after which a head is handed to a person, so a busy fleet handed over PRs that nobody had tried to repair.
// The scene runs the real waiver graph with its owner nodes. Only the fleet's answer («batch.log») is written by the scene.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendReceiptRow } from '../../../kit/receipt/index.js';
import { HANDOFF_MARK, loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import type { SimWorldScenario } from '../types.js';
import { ownerWorld, simPr } from './GOAL-REVIEW-REJECT-AUTO-REPAIR-OWNER-PROOF.js';
import { SAMPLES_1212 } from './review-fail-auto-classify.js';

const CORE = SAMPLES_1212.find(s => s.pr === 45845)!.findings;
const ROOM = { state: 'refused', summary: 'waiting for room: host-a: no CPU slots' };
const SLOT = { state: 'refused', refusal: 'slot-timeout', summary: 'host-a: slot-timeout: no slot on host-a' };
const MISMATCH = { state: 'refused', summary: 'workdir contract refused: universe-mismatch' };
const OTHER = { state: 'refused', summary: 'host-a: child-harness spawn: the PR could not be read' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-NO-ROOM-NOT-COUNTED',
  title: 'A repair that found no room is asked again and never handed to a person; six refusals for another reason still are',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `repair-no-room-s${ctx.seed}-`));
    try {
      const max = loadRepairOwnerPolicy().relaunch.maxRefusals;
      const worlds = {
        room: Array.from({ length: max + 3 }, (_, i) => i % 2 ? SLOT : ROOM),
        other: Array.from({ length: max }, () => OTHER),
        // one refusal short of the limit, the rest is lack of room
        mixed: [...Array.from({ length: max - 1 }, () => OTHER), ROOM, ROOM],
        // handed to a person by the old count, the last answer was «no room»
        handedForRoom: Array.from({ length: max }, () => ROOM),
        // the same, but only the card names the handoff: its mark could not be written
        handedOnCard: Array.from({ length: max }, () => ROOM),
        // handed for room after five other refusals: the sixth one after the reopening still hands it on
        mismatchAroundRoom: [...Array.from({ length: max - 1 }, () => MISMATCH), ROOM, OTHER],
        otherAroundRoom: [...Array.from({ length: max - 1 }, () => OTHER), ROOM, OTHER],
      };
      const kinds: Record<string, string[]> = {};
      let n = 46720;
      for (const [name, answers] of Object.entries(worlds)) {
        const pr = simPr(++n, `fleet/sim-${n}`, `fix(sim): repair ${n}`, CORE), dir = join(root, name);
        const w = ownerWorld(dir, { prs: [pr] }), requests = join(dir, loadRepairOwnerPolicy().launch.dir);
        answers.forEach((envelope, i) => {
          const request = join(requests, `rro-${n}-${pr.info.head.slice(0, 8)}-202612140100${String(i).padStart(2, '0')}`);
          mkdirSync(request, { recursive: true });
          writeFileSync(join(request, 'goals.json'), '[]\n');
          writeFileSync(join(request, 'batch.log'), JSON.stringify({ envelopes: [envelope] }));
          if ((name === 'handedForRoom' && i === answers.length - 1) || (name.endsWith('AroundRoom') && i === max - 1)) writeFileSync(join(request, HANDOFF_MARK), 'handed\n');
          if (name === 'handedOnCard' && i === answers.length - 1) appendReceiptRow(join(dir, 'land-graph', 'receipts.jsonl'), { kind: 'repair', goal: null, pr: n, odi: pr.info.head.split('').reverse().join(''),
            head: pr.info.head, status: 'handed', ref: 'refused: waiting for room', owner: 'OP', batch: request.split('/').at(-1)!, at: '2026-12-14T02:00:00Z' });
        });
        const kind = async () => (await w.tick('green')).owners?.[0]?.kind ?? 'none';
        kinds[name] = [await kind()];
        if (name === 'room') {
          // the new launch finds no room either: it waits, and is still not handed on
          const newest = readdirSync(requests).sort().at(-1)!;
          writeFileSync(join(requests, newest, 'batch.log'), JSON.stringify({ envelopes: [ROOM] }));
          kinds[name].push(await kind());
        }
        kinds[name].push(`launched ${w.launches.length}`);
      }
      ctx.recorder.event('repair.no-room', { kinds });
      const want = { room: ['assign', 'waiting', 'launched 1'], other: ['handoff', 'launched 0'], mixed: ['assign', 'launched 1'], handedForRoom: ['assign', 'launched 1'],
        handedOnCard: ['assign', 'launched 1'], mismatchAroundRoom: ['handoff', 'launched 0'], otherAroundRoom: ['handoff', 'launched 0'] };
      return JSON.stringify(kinds) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'observed ≠ expected', diff: JSON.stringify({ kinds, want }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
