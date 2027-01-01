// #65533: device-shortage daily owner notifications and main's freshFacts failure attribution both keep their results.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runTick } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40); // source: #65533
const T0 = Date.parse('2027-01-04T01:00:00.000Z');
const HOUR_MS = 60 * 60_000; // source: #65533
const DAY_MS = 24 * HOUR_MS; // source: #65533

const prFact = (pr: number, cell: string, withReceipt = false): [number, PrFacts] => [
  pr,
  {
    pr,
    merged: true,
    landedHead: HEAD,
    files: withReceipt ? ['src/app/feature.ts', 'src/app/feature.test.ts'] : ['src/app/feature.ts'],
    securityFindings: [],
    receipt: withReceipt
      ? {
          head: HEAD,
          dir: `PREGATE-GREEN/${pr}-${HEAD.slice(0, 12)}-sim`,
          focusedFiles: 1,
          focused: { pass: 2, fail: 0 },
          grade: 'L2',
          focusedExit: 0,
        }
      : null,
    binding: {
      declared: [cell],
      title: [],
      branch: [],
      pipeline: [],
      selfDeclared: true,
      evidence: [],
    },
  },
];

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-65533-PROOF',
    title: 'Device shortage daily notice and main failure attribution coexist in runTick',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'butler-65533');
      mkdirSync(root, { recursive: true });
      const deviceCell: CellIn = {
        id: 'REAL-DEVICE-A',
        status: 'yellow',
        owner: 'UX/desktop',
        title: 'Real-device login check',
        doneCriterion: 'Verify on physical device',
        evidence: '#101',
      };
      const readyCell: CellIn = {
        id: 'READY-CELL-1',
        status: 'yellow',
        owner: 'TC',
        title: 'Ready cell',
        doneCriterion: 'Completion evidence: bun test src/app/feature.test.ts',
        evidence: '#102',
      };
      const facts = new Map<number, PrFacts>([
        prFact(101, 'REAL-DEVICE-A'),
        prFact(102, 'READY-CELL-1', true),
      ]);
      const posts: Array<{ key: string; to: string; body: string }> = [];
      const mem = fileMemory(root);

      const basePorts = {
        memory: mem,
        merged: new Set([101, 102]),
        readCell: (id: string) => (id === 'REAL-DEVICE-A' ? deviceCell : id === 'READY-CELL-1' ? readyCell : null),
        freshFacts: () => facts,
        sign: () => {
          throw new Error('Unexpected board signature');
        },
        expireHolds: () => [],
        answerHand: () => null,
        escalateHand: () => null,
        post: (key: string, to: string, body: string) => {
          posts.push({ key, to, body });
          return posts.length;
        },
      };

      // C1/U1: device-shortage notice is posted once per 24h and recorded in butler memory
      const r0 = await runTick(
        { now: new Date(T0), version: '0.4.34', cells: [deviceCell], prFacts: facts, holds: [], blocks: [], hands: [] },
        basePorts,
      );
      await runTick(
        { now: new Date(T0 + HOUR_MS), version: '0.4.34', cells: [deviceCell], prFacts: facts, holds: [], blocks: [], hands: [] },
        basePorts,
      );
      await runTick(
        { now: new Date(T0 + DAY_MS), version: '0.4.34', cells: [deviceCell], prFacts: facts, holds: [], blocks: [], hands: [] },
        basePorts,
      );

      const shortagePosts = posts.filter(p => p.key.startsWith('device-shortage:UX:'));
      const shortageCases = mem.cases().filter(c => c.kind === 'device-shortage');
      const t0Iso = new Date(T0).toISOString();
      if (
        !r0.deviceTopics?.includes('REAL-DEVICE-A') ||
        shortagePosts.length !== 2 ||
        !shortagePosts[0]?.body.includes(`REAL-DEVICE-A (since ${t0Iso})`) ||
        shortageCases.length !== 2
      ) {
        return simWorldFailure(
          `device-shortage behavior mismatch: posts=${shortagePosts.length} cases=${shortageCases.length}`,
          'device-shortage-proof-mismatch',
        );
      }

      // E1: main's freshFacts failure attribution keeps subject=cellId and notSigned non-empty
      const failRoot = join(ctx.universeRoot, 'butler-65533-fail');
      mkdirSync(failRoot, { recursive: true });
      const failMem = fileMemory(failRoot);
      const failed = await runTick(
        { now: new Date(T0), version: '0.4.34', cells: [readyCell], prFacts: facts, holds: [], blocks: [], hands: [] },
        {
          ...basePorts,
          memory: failMem,
          freshFacts: () => {
            throw new Error('injected freshFacts failure');
          },
        },
      );
      const verifyFailed = failMem.cases().filter(c => c.kind === 'verify-failed');
      if (
        verifyFailed.length !== 1 ||
        verifyFailed[0]?.subject !== 'READY-CELL-1' ||
        verifyFailed[0]?.why !== 'injected freshFacts failure' ||
        failed.notSigned.length !== 1 ||
        failed.notSigned[0]?.cell !== 'READY-CELL-1'
      ) {
        return simWorldFailure(
          `main failure attribution mismatch: cases=${JSON.stringify(verifyFailed)} notSigned=${JSON.stringify(failed.notSigned)}`,
          'main-failure-attribution-mismatch',
        );
      }

      return { ok: true };
    },
  },
];
