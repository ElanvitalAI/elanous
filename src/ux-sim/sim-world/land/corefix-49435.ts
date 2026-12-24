import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps } from '../../../land-graph/land-graph.js';
import { appendSecurityFu, loadSecurityFuPolicy } from '../../../land-graph/post-land-security-fu.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49435', title: 'Failed snapshot records this tick and fails both CLI doors',
  async run({ universeRoot }) {
    const errors: string[] = [];
    const bin = join(universeRoot, 'fake-bin'); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho snapshot-unavailable >&2\nexit 1\n', { mode: 0o755 });
    for (const [name, args] of [['graph', ['land', 'graph', 'tick']], ['once', ['land-graph', '--once']]] as const) {
      const root = join(universeRoot, name); mkdirSync(root, { recursive: true });
      const p = spawnElanousSync([`--test=${root}`, ...args, '--json'], {
        stateDir: root, cwd: process.cwd(), encoding: 'utf8', timeout: 60000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      });
      let out: any = {}; try { out = JSON.parse(p.stdout.toString().trim()); } catch {}
      if (!(p.status !== 0 && p.status !== null && out.skipped === 'gh-error' && String(out.error).includes('gh-error'))) errors.push(`${name}: expected snapshot gh-error and nonzero exit, observed exit=${p.status} skipped=${out.skipped} error=${out.error}`);
    }
    for (const failure of ['snapshot', 'body', 'normal'] as const) {
      const root = join(universeRoot, failure); const home = join(root, 'land-graph'); mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ landedReadActor: 'old', landedReads: { gh: 99 }, readError: 'old error' }));
      let reads = 0;
      if (failure !== 'normal') appendSecurityFu(root, { at: '2026-12-23T00:00:00Z', pr: 123, head: 'a'.repeat(40), score: 1, findingsRef: 'sim', owner: 'TC', cc: 'OP', state: 'open', classes: ['auth'] }, loadSecurityFuPolicy().ledger);
      const d: LandDeps = {
        stateRoot: root, mode: 'live', slots: 0, now: () => new Date('2026-12-23T00:00:00Z'),
        beginLandedReads: () => 'actor-new', landedReadStats: () => ({ gh: reads }),
        ledgerRows: () => [],
        listPrs: async () => {
          if (failure === 'snapshot') throw new Error('snapshot-down');
          if (failure === 'body') return Object.assign([], { map: () => { throw new Error('body-down'); } });
          return [];
        },
        ...(failure !== 'normal' ? { postLandPolicy: { scope: 'security-4', readbackMaxH: 48, cc: 'OP', receiptLine: 'security review' }, landedPr: async () => { reads++; return null; } } : {}),
        prNow: async () => null, receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 0, fail: 0 }),
        security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      };
      const result = await tickLand(d);
      let disk: any = {}; try { disk = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')); } catch {}
      const err = failure === 'snapshot' ? 'gh-error: snapshot-down' : failure === 'body' ? 'body-error: body-down' : undefined;
      if ((failure !== 'normal' && reads !== 1) || result.landedReadActor !== 'actor-new' || result.landedReads?.gh !== reads || result.error !== err || disk.landedReadActor !== 'actor-new' || disk.landedReads?.gh !== reads || (err ? disk.readError !== err : disk.readError != null)) {
        errors.push(`${failure}: expected actor-new gh=${reads} error=${err ?? 'none'} in result and last-tick, observed ${JSON.stringify({ result, disk })}`);
      }
    }
    return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
  },
}];
