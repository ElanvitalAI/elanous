// Measure the real steward tick at completion, including its unavailable-Git fallback.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLedger, readLedger, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { landGraphAgentTick } from '../../../loop-agent/v3/land-graph-kind.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } from '../../../land-steward/memory.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-6C2C262D9192CFD2C64C-REST-REMAINING',
  title: 'Steward measures after landing and preserves the ledger when Git fails',
  async run(ctx) {
    const root = ctx.universeRoot;
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    let time = Date.parse('2026-11-27T01:00:00Z');
    let merged = false, landCalls = 0;
    const head = '000007' + 'a'.repeat(34);
    const p: PrInfo = { number: 7, head, base: 'main', draft: false, state: 'OPEN', title: 'pr 7', author: 'UX', files: ['src/f7.ts'], headRef: 'b7' };
    const deps: LandDeps = {
      now: () => new Date(time), stateRoot: root, mode: 'live', slots: 2, org: { path: org },
      listPrs: async () => merged ? [] : [p], prNow: async () => ({ ...p, state: merged ? 'MERGED' : 'OPEN' }),
      receipt: (n, h) => ({ dir: `/r/${n}-${h.slice(0, 12)}-minim5`, head: h, host: 'minim5', focused: ['a.test.ts'], rawDir: '', focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
      land: async () => { landCalls++; time += 20 * 60_000; merged = true; return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
    };
    appendLedger(root, { at: '2026-11-27T00:59:00Z', pr: 8, head: '000008' + 'a'.repeat(34), mode: 'live', event: 'landed' });
    const ports = { memory: fileMemory(root), channel: () => {} };
    const identity = { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR };
    const git = [
      '2026-11-27T01:19:59Z\0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0Tick land (#7)\0\0',
      '2026-11-27T00:59:00Z\0bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\0Previous land (#8)\0\0',
      '2026-11-27T00:50:00Z\0cccccccccccccccccccccccccccccccccccccccc\0Manual land (#9)\0\0',
      '2026-11-27T00:40:00Z\0dddddddddddddddddddddddddddddddddddddddd\0Manual land (#10)\0\0',
      '2026-11-27T00:15:00Z\0eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\0Outside hour (#11)\0\0',
    ].join('');
    const first = await landGraphAgentTick(deps, { ...ports, runLandGit: () => ({ status: 0, stdout: git }) }, loadCards(), identity);
    assert.deepEqual(first.landed, [7]);
    assert.equal(first.at, '2026-11-27T01:20:00.000Z');
    assert.equal(first.kpi?.landsLastHour, 4);
    assert.equal(first.kpi?.ledgerLandsLastHour, 2);
    const failed = await landGraphAgentTick(deps, { ...ports, runLandGit: () => ({ status: 128, stdout: '' }) }, loadCards(), identity);
    assert.equal(failed.kpi?.landsLastHour, null);
    assert.equal(failed.kpi?.landsToday, null);
    assert.equal(failed.kpi?.ledgerLandsLastHour, 2);
    assert.equal(failed.slots, null);
    const landed = readLedger(root).filter(row => row.event === 'landed' && row.pr === 7);
    assert.equal(landCalls, 1);
    assert.equal(landed.length, 1);
    assert.equal(landed[0]?.doneAt, '2026-11-27T01:20:00.000Z');
    ctx.recorder.event('land-steward-measurement', { gitLands: first.kpi?.landsLastHour, ledgerLands: failed.kpi?.ledgerLandsLastHour });
    return { ok: true };
  },
}];
