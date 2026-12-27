// Real land command and writer; only the state root is a simulated device.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { holdsLastGoodPath, holdsPath, readHolds, setHold, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { carriedHold, heldOpenPrs } from '../../../land-graph/carried-hold.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOLD-NUMBER-IS-A-NUMBER',
  title: 'Invalid hold requests never write a hold',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'holds');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const before = '{"42":{"reason":"keep","by":"DIRECTOR","at":"2026-01-01"}}';
    writeFileSync(holdsPath(root), before);
    const errors: string[] = [];
    const oldError = console.error, oldExit = process.exitCode;
    let cliOk = true;
    try {
      console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
      for (const input of ['NaN', '0', '-1', '1.5', '12 34', '']) {
        process.exitCode = 0;
        const program = new Command();
        registerLandCommands(program, () => ({ stateRoot: root }) as LandDeps);
        await program.parseAsync(['land', 'hold', '--reason', 'test', '--', input], { from: 'user' });
        if (process.exitCode !== 1 || !errors.at(-1)?.includes('positive integer') || readFileSync(holdsPath(root), 'utf8') !== before) cliOk = false;
      }
      let writerOk = true;
      for (const pr of [NaN, 0, -1, 1.5]) {
        try { setHold(root, pr, 'test', 'OP'); writerOk = false; } catch (e) { if (!String(e).includes('positive integer')) writerOk = false; }
        if (readFileSync(holdsPath(root), 'utf8') !== before) writerOk = false;
      }
      const warnings: string[] = [];
      const oldWarn = console.warn;
      let landingOk = true, keysOk = true, unreadableOk = false;
      try {
        console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
        const hold = { reason: 'director hold', by: 'DIRECTOR', at: '2026-12-26T00:00:00Z' };
        const target = { slug: 'sim/repo' };
        const snapshot = snapshotPath(root, target);
        mkdirSync(join(snapshot, '..'), { recursive: true });
        const head = 'a'.repeat(40);
        writeFileSync(snapshot, JSON.stringify({ v: 1, slug: 'sim/repo', fetchedAt: Date.now(), askedAt: Date.now(), by: 1,
          prs: [{ number: 58257, headRefOid: head, changedFiles: 1, files: [{ path: 'src/held.ts' }] }] }));
        for (const key of ['#58257', ' 58257 ']) {
          writeFileSync(holdsPath(root), JSON.stringify({ NaN: hold, [key]: hold }));
          const other = key === '#58257' ? 58258 : 58260;
          const prs: PrInfo[] = [
            { number: 58257, head, base: 'main', draft: false, state: 'OPEN', title: 'held', author: 'sim', files: ['src/held.ts'] },
            { number: other, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'green', author: 'sim', files: ['src/green.ts'] },
          ];
          const held = heldOpenPrs(root, target);
          const carry = carriedHold(() => ({ status: null, stdout: '' }), 'origin/main', 58258, prs[1]!.head, ['src/green.ts'], held,
            { get: () => undefined, put: () => {} }, () => null);
          keysOk &&= held.length === 1 && held[0]?.pr === 58257 && held[0]?.head === head && carry === null;
          const landed: number[] = [];
          const deps: LandDeps = {
            now: () => new Date('2026-12-26T00:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 2,
            listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
            receipt: (_n, h) => ({ dir: '/sim/receipt', head: h, host: 'sim', focused: ['test/green.test.ts'], rawDir: '/sim/raw' }),
            olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
            land: async p => { landed.push(p.number); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
          } as LandDeps;
          const result = await tickLand(deps);
          ctx.recorder.event('hold.landing', { key, landed, result: result.landed, decisions: result.decisions.map(d => ({ pr: d.pr, action: d.action, why: d.why })) });
          landingOk &&= JSON.stringify(landed) === (key === '#58257' ? '[58258]' : '[58260]')
            && JSON.stringify(result.landed) === (key === '#58257' ? '[58258]' : '[58260]')
            && result.decisions.some(d => d.pr === 58257 && d.action === 'hold');
          readHolds(root);
        }
        keysOk &&= warnings.filter(line => line.includes('"NaN"')).length === 1;
        writeFileSync(holdsPath(root), '{broken'); writeFileSync(holdsLastGoodPath(root), '{broken');
        const secure: PrInfo = { number: 58259, head: 'c'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'secure', author: 'sim', files: ['src/secret/vault-store.ts'] };
        const { vetoFor } = await import('../../../land-graph/land-graph.js');
        unreadableOk = !!vetoFor({ org: {}, judHold: () => null }, readHolds(root), secure)?.includes('land holds unreadable');
      } finally { console.warn = oldWarn; }
      ctx.recorder.event('hold.invalid', { cliOk, writerOk, landingOk, keysOk, unreadableOk });
      return cliOk && writerOk && landingOk && keysOk && unreadableOk ? { ok: true }
        : { ok: false, diff: `invalid request: cli=${cliOk} writer=${writerOk} landing=${landingOk} keys=${keysOk} unreadable=${unreadableOk}` };
    } finally { console.error = oldError; process.exitCode = oldExit; }
  },
}];
