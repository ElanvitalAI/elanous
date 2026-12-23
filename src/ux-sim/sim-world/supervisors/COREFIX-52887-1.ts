import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { checkMainTypes, type MainTypesIo } from '../../../land-graph/train/main-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52887-1',
  title: 'checkMainTypes reports a new structural object type error in the same file and TS code instead of treating it as same',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-52887-1-'));
    try {
      const now = new Date('2026-12-23T00:00:00Z');
      let currentErrors: string[] = [];
      const history: { sha: string; pr: number; files: string[] }[] = [];

      const io: MainTypesIo = {
        clock: () => new Date(now),
        lands: (from, to) => {
          const fromIdx = history.findIndex(h => h.sha === from);
          const toIdx = history.findIndex(h => h.sha === to);
          if (fromIdx < 0 || toIdx < 0) return null;
          return history.slice(fromIdx + 1, toIdx + 1).reverse();
        },
        check: async () => ({ errors: currentErrors, by: 'tsgo' }),
      };

      const land = (n: number, files: string[]) => {
        const sha = String(n).padStart(40, '0');
        history.push({ sha, pr: n, files });
        return sha;
      };
      const step = (n: number, files: string[], errors: string[]) => {
        now.setTime(+now + 11 * 60_000);
        currentErrors = errors;
        return checkMainTypes(root, land(n, files), io);
      };
      const open = () => failures(root).filter(r => !r.closed && r.ref?.startsWith('main-types:'));

      // Round 1: baseline structural object type error in src/a.ts
      const r1 = await step(1, ['src/a.ts'], [
        "src/a.ts: error TS2322: Type '{ a: number; }' is not assignable to type '{ b: string; }'.",
      ]);
      if (r1 !== 'same' || open().length !== 0) {
        return simWorldFailure(`round 1 baseline expected same/0 open, got ${r1}/${open().length}`);
      }

      // Round 2: different structural object type error in same file & TS code -> MUST be 'new-errors'
      const r2 = await step(2, ['src/a.ts'], [
        "src/a.ts: error TS2322: Type '{ x: boolean; }' is not assignable to type '{ y: Date; }'.",
      ]);
      const open2 = open();
      if (r2 !== 'new-errors' || open2.length !== 1 || open2[0]!.ref !== 'main-types:2') {
        return simWorldFailure(`round 2 different object type error expected new-errors/main-types:2, got ${r2}/${JSON.stringify(open2.map(o => o.ref))}`);
      }

      // Round 3: another checker prints the same error with '{ ... }' truncation -> MUST remain 'same'
      const r3 = await step(3, ['src/c.ts'], [
        "src/a.ts: error TS2322: Type '{ x: boolean; }' is not assignable to type '{ ... }'.",
      ]);
      if (r3 !== 'same' || open().length !== 1) {
        return simWorldFailure(`round 3 truncated same error expected same/1 open, got ${r3}/${open().length}`);
      }

      // Round 4: different truncated structural error -> MUST be 'new-errors' and close old failure
      const r4 = await step(4, ['src/a.ts'], [
        "src/a.ts: error TS2322: Type '{ z: string; ... }' is not assignable to type '{ y: Date; }'.",
      ]);
      const open4 = open();
      if (r4 !== 'new-errors' || open4.length !== 1 || open4[0]!.ref !== 'main-types:4') {
        return simWorldFailure(`round 4 different truncated error expected new-errors/main-types:4, got ${r4}/${JSON.stringify(open4.map(o => o.ref))}`);
      }

      // Round 5 & 6: union type errors without ellipsis changing from one union to another
      const r5 = await step(5, ['src/u.ts'], [
        "src/a.ts: error TS2322: Type '{ z: string; ... }' is not assignable to type '{ y: Date; }'.",
        "src/u.ts: error TS2322: Type 'string | number' is not assignable to type 'never'.",
      ]);
      const r6 = await step(6, ['src/u.ts'], [
        "src/a.ts: error TS2322: Type '{ z: string; ... }' is not assignable to type '{ y: Date; }'.",
        "src/u.ts: error TS2322: Type 'boolean | symbol' is not assignable to type 'never'.",
      ]);
      if (r5 !== 'new-errors' || r6 !== 'new-errors') {
        return simWorldFailure(`round 5/6 union type change expected new-errors/new-errors, got ${r5}/${r6}`);
      }

      ctx.recorder.event('corefix-52887-1', { r1, r2, r3, r4, r5, r6 });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
