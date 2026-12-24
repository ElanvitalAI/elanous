import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { captainHere, type Chunk } from '../../../kit/grid/captain-live.js';
import { makeGreenChunk } from '../../../kit/grid/green-chunk.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { patch } from './GRID-GREEN-MEASURE.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-GREEN-CAPTAIN', title: 'A measuring captain stays alive and says what fell', async run(ctx) {
  try {
    for (const reject of [0, 1, 2]) {
    const root = join(ctx.universeRoot, `reject-${reject}`), repo = join(root, 'repo'); mkdirSync(root, { recursive: true });
    execFileSync('git', ['clone', '--shared', '--no-checkout', '--quiet', process.cwd(), repo]);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
    git('sparse-checkout', 'set', '--no-cone', '/src/kit/grid/evidence.ts', '/src/ux-sim/green-measure-proposal.json', '/src/other'); git('checkout', '-q');
    const evidenceFile = join(repo, 'src/kit/grid/evidence.ts');
    writeFileSync(evidenceFile, `${readFileSync(evidenceFile, 'utf8')}\n// landed\n`); git('add', 'src/kit/grid/evidence.ts'); git('commit', '-qm', 'landed (#101)');
    symlinkSync(join(process.cwd(), 'node_modules'), join(repo, 'node_modules'), 'dir');
    const base = git('rev-parse', 'HEAD');
    const cell: LockedCell = { cell: 'A', rows: [['R', 'A row']], parts: [{ row: 'R', part: 'P', kind: 'promise', event: 'event', expect: 'expect' }], written_by: 'writer', second_reader: 'reader', at: 'now', sha256: '' }; cell.sha256 = lockedHash(cell);
    const made = makeGreenChunk({ repo, stateRoot: root, base, batch: 'batch', captain: 'captain', places: 1, names: ['A'], busy: [], locked: [cell], evidenceOf: () => 'landed #101' });
    // No landed product is needed to exercise the captain; the patch itself names the product to cut.
    const e = { ...made.chunk.envelopes[0], measurement: { locked: [cell], stored: [], patches: {} } } as Chunk['envelopes'][number];
    assert.ok(e); const chunk: Chunk = { ...made.chunk, envelopes: [e] }, id = envelopeId(e);
    writeFileSync(join(root, 'chunk.json'), JSON.stringify(chunk));
    writeFileSync(join(root, 'lease.json'), JSON.stringify({ batch: chunk.batch, captain: chunk.captain, until: Date.now() + 600000 }));
    mkdirSync(join(repo, 'src/ux-sim'), { recursive: true });
    writeFileSync(join(repo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows: [{ cell: 'A', row: 'R', text: 'A row', scene: 'fleet/GRID-PIECE-WITHOUT-CODE', parts: [{ text: 'P', patch }] }], missing: [] }));
    git('add', 'src/ux-sim/green-measure-proposal.json'); git('commit', '-qm', 'body'); const head = git('rev-parse', 'HEAD');
    let offers = 0, bodies = 0, feedback = '';
    const end = await captainHere(root, repo, { keep: true, now: Date.now, see: async () => new Map(), measurementRunner: pathToFileURL(join(process.cwd(), 'src/ux-sim/sim-world/fleet/GRID-GREEN-CAPTAIN-RUNNER.ts')).href, batch: async goal => { bodies++; if (bodies > 1) feedback = JSON.stringify(goal); return [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${head}\nGRID_RECEIPT ${id}\nD1 proven done\nGRID_END` }]; }, wait: async () => {
      const file = join(root, 'keep', `${id}.json`);
      if (existsSync(file)) { const offer = JSON.parse(readFileSync(file, 'utf8')); offers++; writeFileSync(join(root, 'kept', `${id}.json`), JSON.stringify({ head: offer.head, ...(offers <= reject ? { no: 'sample differs' } : {}) })); }
    } });
    const rows = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const row = rows.find(r => r.settled === 'measured'); assert.ok(row); assert.equal('results' in row, false); assert.deepEqual(row.whole, ['A']);
    const full = JSON.parse(readFileSync(join(root, 'measured', `${row.head}.json`), 'utf8')); assert.equal(full.envelope, id); assert.equal(full.head, row.head); assert.equal(full.results[0].record.without, 'red');
    assert.equal(offers, reject ? 2 : 1); assert.equal(bodies, reject ? 2 : 1); if (reject) assert.match(feedback, /sample differs/u); assert.equal(end.done, reject === 2 ? 0 : 1); if (reject === 2) { assert.equal(end.stuck, 1); assert.match(JSON.stringify(rows.at(-1)), /sample differs/u); }
    if (!reject) {
      // The next captain receives HQ's last row, but no answer to the offer.
      writeFileSync(join(root, 'receipts.jsonl'), `${JSON.stringify(row)}\n`);
      rmSync(join(root, 'kept', `${id}.json`), { force: true });
      rmSync(join(root, 'keep', `${id}.json`), { force: true });
      let offered = 0;
      const again = await captainHere(root, repo, { keep: true, now: Date.now, see: async () => new Map(), batch: async () => { throw new Error('measured piece was sent to a body'); }, wait: async () => {
        const file = join(root, 'keep', `${id}.json`); if (existsSync(file)) { offered++; writeFileSync(join(root, 'kept', `${id}.json`), JSON.stringify({ head: JSON.parse(readFileSync(file, 'utf8')).head })); }
      } });
      assert.equal(offered, 1); assert.equal(again.done, 1);
      const taken = await captainHere(root, repo, { keep: true, now: Date.now, see: async () => new Map(), batch: async () => { throw new Error('taken piece was sent to a body'); } });
      assert.equal(taken.done, 1);
      const hq = join(root, 'hq'), books = join(hq, 'loop-agents', 'grid'); mkdirSync(books, { recursive: true });
      const hqFile = join(books, 'batch.json'), receiptCommand = () => { const r = spawnElanousSync(['--config-dir', hq, 'fleet', 'union', 'receipts', '--batch', 'batch'], { stateDir: hq, cwd: process.cwd(), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }); assert.equal(r.status, 0, String(r.stderr)); return JSON.parse(String(r.stdout)); };
      writeFileSync(hqFile, JSON.stringify({ batch: 'batch', chunk })); assert.equal(receiptCommand().waitingForHq, null);
      writeFileSync(hqFile, JSON.stringify({ batch: 'batch', chunk, rows: [] })); assert.equal(receiptCommand().waitingForHq, 0);
      writeFileSync(hqFile, JSON.stringify({ batch: 'batch', chunk, rows: [{ ...row, left: [{ cell: 'A', row: 'R', part: 'P', reason: '__proto__' }] }, { settled: 'taken', envelope: id, head: base }] })); const mismatch = receiptCommand(); assert.equal(mismatch.waitingForHq, 1); assert.equal(mismatch.fell.__proto__, 1); assert.deepEqual(mismatch.measuredWholeAndTaken, []);
      writeFileSync(hqFile, JSON.stringify({ batch: 'batch', chunk, rows: [row] })); const waiting = receiptCommand(); assert.deepEqual(waiting.cells, ['A']); assert.equal(waiting.waitingForHq, 1); assert.deepEqual(waiting.measuredWholeAndTaken, []);
      const finalRows = readFileSync(join(root, 'receipts.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      writeFileSync(hqFile, JSON.stringify({ batch: 'batch', chunk, rows: finalRows })); const reported = receiptCommand(); assert.equal(reported.waitingForHq, 0); assert.deepEqual(reported.measuredWholeAndTaken, ['A']);
      // Two pieces, each with its own scene: HQ takes both, both stand on the common branch, and the proposals do not.
      const two = join(root, 'two'); mkdirSync(join(two, 'kept'), { recursive: true });
      const twins = ['TWIN-A', 'TWIN-B'].map(name => {
        const c: LockedCell = { ...cell, cell: name, sha256: '' }; c.sha256 = lockedHash(c);
        const piece = { ...e, do: `${e.do} ${name}`, measurement: { locked: [c], stored: [], patches: {} } } as Chunk['envelopes'][number], sceneFile = `src/ux-sim/sim-world/fleet/${name}.ts`;
        git('checkout', '-q', '--detach', base); for (const folder of ['src/ux-sim/sim-world/fleet', 'src/ux-sim/worlds/packs/fleet']) mkdirSync(join(repo, folder), { recursive: true });
        writeFileSync(join(repo, sceneFile), `export const simWorldScenarios = [{ id: '${name}' }];\n`); writeFileSync(join(repo, `src/ux-sim/worlds/packs/fleet/${name}.yaml`), `schema: 1\nworld: fleet\nscenarios:\n  - id: ${name}\n    module: ${sceneFile}\n`);
        writeFileSync(join(repo, 'src/ux-sim/green-measure-proposal.json'), JSON.stringify({ rows: [{ cell: name, row: 'R', text: 'A row', scene: `fleet/${name}`, parts: [{ text: 'P', patch }] }], missing: [] }));
        git('add', '--sparse', sceneFile, `src/ux-sim/worlds/packs/fleet/${name}.yaml`, 'src/ux-sim/green-measure-proposal.json'); git('commit', '-qm', name); return { name, piece, id: envelopeId(piece), sceneFile, head: git('rev-parse', 'HEAD') };
      });
      git('checkout', '-q', '--detach', head);
      writeFileSync(join(two, 'chunk.json'), JSON.stringify({ ...chunk, batch: 'two', envelopes: twins.map(t => t.piece) })); writeFileSync(join(two, 'lease.json'), JSON.stringify({ batch: 'two', captain: chunk.captain, until: Date.now() + 600000 }));
      const both = await captainHere(two, repo, { keep: true, now: Date.now, see: async () => new Map(), measurementRunner: pathToFileURL(join(process.cwd(), 'src/ux-sim/sim-world/fleet/GRID-GREEN-CAPTAIN-RUNNER.ts')).href,
        batch: async goal => { const t = twins.find(x => JSON.stringify(goal).includes(x.id))!; return [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${t.head}\nGRID_RECEIPT ${t.id}\nD1 proven done\nGRID_END` }]; },
        wait: async () => { for (const t of twins) { const file = join(two, 'keep', `${t.id}.json`); if (existsSync(file)) writeFileSync(join(two, 'kept', `${t.id}.json`), JSON.stringify({ head: JSON.parse(readFileSync(file, 'utf8')).head })); } } });
      assert.equal(both.done, 2, JSON.stringify(both.left)); assert.ok(both.head);
      const joinedFiles = git('diff', '--name-only', base, both.head!).split('\n'); assert.ok(twins.every(t => joinedFiles.includes(t.sceneFile)), 'both scenes stand on the common branch'); assert.ok(!joinedFiles.some(f => f.includes('proposal')), 'no proposal goes to main');
      const slow = join(root, 'slow'); mkdirSync(slow);
      git('checkout', '-q', '--detach', base); writeFileSync(join(repo, 'src/other'), 'independent piece\n'); git('add', 'src/other'); git('commit', '-qm', 'other piece'); const otherHead = git('rev-parse', 'HEAD'); git('checkout', '-q', '--detach', head);
      assert.notEqual(otherHead, base); git('merge-base', '--is-ancestor', base, otherHead);
      const other = { ...e, do: `${e.do} other`, measurement: undefined, write: ['src/other'] }, otherId = envelopeId(other);
      writeFileSync(join(slow, 'chunk.json'), JSON.stringify({ ...chunk, places: 2, envelopes: [e, other] }));
      const realStart = Date.now(), now = () => 1_000_000 + (Date.now() - realStart) * 2000;
      writeFileSync(join(slow, 'lease.json'), JSON.stringify({ batch: chunk.batch, captain: chunk.captain, until: now() + 2_000_000_000 }));
      let secondBeforeMeasured = false; const beats = new Set<string>();
      const observe = setInterval(() => { const lines = existsSync(join(slow, 'receipts.jsonl')) ? readFileSync(join(slow, 'receipts.jsonl'), 'utf8') : ''; if (lines.includes(otherId) && !lines.includes('"settled":"measured"')) secondBeforeMeasured = true; if (existsSync(join(slow, 'beat.json'))) beats.add(readFileSync(join(slow, 'beat.json'), 'utf8')); }, 50);
      const slowEnd = await captainHere(slow, repo, { keep: true, now, measurementRunner: pathToFileURL(join(process.cwd(), 'src/ux-sim/sim-world/fleet/GRID-GREEN-CAPTAIN-RUNNER.ts')).href,
        see: async (_c, piece) => new Map(piece.done.map(d => [d.id, { state: 'green' as const, by: 'scene green' }])),
        batch: async goal => { const name = JSON.stringify(goal).includes(id) ? id : otherId; return [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${name === id ? head : otherHead}\nGRID_RECEIPT ${name}\nD1 proven done\nGRID_END` }]; },
        wait: async () => { for (const name of [id, otherId]) { const file = join(slow, 'keep', `${name}.json`); if (existsSync(file)) writeFileSync(join(slow, 'kept', `${name}.json`), JSON.stringify({ head: JSON.parse(readFileSync(file, 'utf8')).head })); }
          const lines = existsSync(join(slow, 'receipts.jsonl')) ? readFileSync(join(slow, 'receipts.jsonl'), 'utf8') : ''; if (lines.includes(otherId) && !lines.includes('"settled":"measured"')) secondBeforeMeasured = true;
          if (existsSync(join(slow, 'beat.json'))) beats.add(readFileSync(join(slow, 'beat.json'), 'utf8'));
          await new Promise(resolve => setTimeout(resolve, 50)); }
      });
      clearInterval(observe); assert.equal(slowEnd.done, 2, JSON.stringify(slowEnd.left)); assert.ok(secondBeforeMeasured); assert.ok(beats.size >= 2, 'beat must advance while measuring'); assert.ok(now() - 1_000_000 > 3_600_000);
      const cut = join(root, 'cut'); mkdirSync(cut); writeFileSync(join(cut, 'chunk.json'), JSON.stringify(chunk));
      writeFileSync(join(cut, 'lease.json'), JSON.stringify({ batch: chunk.batch, captain: chunk.captain, until: Date.now() + 600000 }));
      const marker = join(cut, 'survived'); git('config', 'grid.test-marker', marker);
      const ended = await captainHere(cut, repo, { keep: true, now: () => existsSync(`${marker}.started`) ? Date.now() + 1_000_000 : Date.now(), measurementRunner: pathToFileURL(join(process.cwd(), 'src/ux-sim/sim-world/fleet/GRID-GREEN-CAPTAIN-RUNNER.ts')).href,
        see: async () => new Map(), batch: async goal => [{ id: goal.id, state: 'done', summary: `CAPSULE_SHIP job branch=piece head=${head}\nGRID_RECEIPT ${id}\nD1 proven done\nGRID_END` }] });
      assert.ok(existsSync(`${marker}.started`)); assert.equal(ended.stopped, 'lease-lost'); assert.equal(existsSync(join(cut, 'measured')), false);
      await new Promise(resolve => setTimeout(resolve, 5500)); assert.equal(existsSync(marker), false, 'a measuring descendant survived'); assert.equal(git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length, 1);
      assert.doesNotMatch(existsSync(join(cut, 'receipts.jsonl')) ? readFileSync(join(cut, 'receipts.jsonl'), 'utf8') : '', /"settled":"measured"/u);
    }
    }
    ctx.recorder.event('grid.measure', { normal: true, rejection: true }); return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the measuring captain did not finish', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];