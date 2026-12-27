import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// The source board is unavailable: these are the limits reported in the incident, not a transcription of its rows.
const cases = [
  ['IMMUNE-WATCH-VITALS-7-LIVE', 'Two false alarms → signal only'],
  ['OVER-TREATMENT', 'Too much treatment → blocked'],
  ['TREATMENT-FAILED', 'Treatment failed → one step up'],
] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-NAMED-BOUNDARY-IS-NEVER-EMPTIED', title: 'A named boundary is not emptied',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'board'), home = join(root, 'home'), repo = resolve(import.meta.dir, '../../../..'), file = join(root, 'in.json'), version = '0.0.1';
    mkdirSync(join(root, 'release', version), { recursive: true });
    writeFileSync(join(root, 'release', version, 'checklist.json'), JSON.stringify({ version, items: [], history: [] }));
    const cli = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'release', 'checklist', ...args, '--version', version], { stateDir: root, bin: join(repo, 'bin/elanous.mjs'), cwd: repo, encoding: 'utf8', timeout: 60000, env: { ...process.env, HOME: home, ELANOUS_TRACK: 'OP' } });
    const proof = { kind: 'sim', ref: 'supervisors/A-NAMED-BOUNDARY-IS-NEVER-EMPTIED', status: 'new' };
    const cell = (id: string, edge: string) => ({ id, title: id, priority: 'P1', done: `${id} opens`, contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: `${id.toLowerCase()} opens`, security4: 'none', proof }], edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `Event for ${id.toLowerCase()}`, proof }] } });
    const probes = [
      ['FU-RECOVERY-AAAAAAAA-1', 'Two alarms → signal only', 'Alarms are considered', 'two-step'],
      ['FU-RECOVERY-BBBBBBBB-1', 'A red lamp means stop', '', 'unfamiliar wording'],
      ['FU-RECOVERY-CCCCCCCC-1', 'Unsafe input is refused', 'Unsafe input is noted', 'refusal softened'],
      ['FU-RECOVERY-DDDDDDDD-1', 'Three alarms → signal only', 'Three alarms → signal only; log it', 'stricter'],
      ['FU-RECOVERY-EEEEEEEE-1', 'Four alarms → signal only', 'Alarms are considered', 'history'],
    ] as const;
    const cells = [...cases, ['FILLER', 'Inputs outside the reported failures keep their current results'] as const].flatMap(([id, edge]) => [cell(id, edge), cell(`${id}-COPY-A`, `${edge} A`), cell(`${id}-COPY-B`, `${edge} B`)]);
    cells.push(...probes.map(([id, edge]) => cell(id, edge)));
    writeFileSync(file, cells.map(c => JSON.stringify(c)).join('\n') + '\n');
    const added = cli('add-bulk', '--file', file);
    if (added.status !== 0) return simWorldFailure(`expected board creation for all cells; observed ${added.status} ${added.stderr}`);
    // Restore the historical copied rows directly in the synthetic ledger; today's add door rejects them.
    const db = new Database(join(root, 'release', 'features.sqlite'));
    for (const [id, edge] of [...cases, ['FILLER', 'Inputs outside the reported failures keep their current results'] as const]) {
      for (const suffix of ['-COPY-A', '-COPY-B']) {
        const key = id + suffix;
        const row = db.query('SELECT goal_contract FROM assignments WHERE version = ? AND feature_id = ?').get(version, key) as { goal_contract: string };
        const contract = JSON.parse(row.goal_contract); contract.edges[0].case = edge;
        db.query('UPDATE assignments SET goal_contract = ? WHERE version = ? AND feature_id = ?').run(JSON.stringify(contract), version, key);
      }
    }
    db.close();
    // Read persisted board state directly: repeated CLI startup dominates the both-engine wall cap.
    const read = (id: string) => {
      const db = new Database(join(root, 'release', 'features.sqlite'), { readonly: true });
      try {
        const row = db.query('SELECT goal_contract FROM assignments WHERE version = ? AND feature_id = ?').get(version, id) as { goal_contract: string } | null;
        if (!row) throw new Error(`expected persisted contract for ${id}; observed no row`);
        return JSON.parse(row.goal_contract);
      } finally { db.close(); }
    };
    const ask = (id: string) => { const expected = read(id); writeFileSync(file, JSON.stringify({ expected, noEdge: 'no boundary', boundary: 'none', event: `A new unique event for ${id.toLowerCase()}`, leaving: 'none', author: 'google', checker: 'openai', verdict: 'accept' })); return cli('rows', id, '--file', file); };
    const decision = join(home, 'elanous-hq', 'seats', 'OP', 'DECISIONS-OP.tsv'); mkdirSync(join(home, 'elanous-hq', 'seats', 'OP'), { recursive: true });
    writeFileSync(decision, '2026-12-26T00:00:00Z\tNO-EDGE-OTHER\tapproved\tDIRECTOR\tDIRECTOR\n');
    const failures: string[] = [];
    for (const [id] of cases) {
      const before = JSON.stringify(read(id)), result = ask(id), after = JSON.stringify(read(id));
      if (result.status === 0 || before !== after || !(result.stderr as string).includes('old edge names a condition')) failures.push(`${id}: expected refusal and unchanged board; observed status=${result.status} unchanged=${before === after} stderr=${result.stderr}`);
      const contract = JSON.parse(before); contract.edges = []; contract.fault_without_edge = 'no boundary'; writeFileSync(file, JSON.stringify(contract));
      const set = cli('set', id, '--contract', file, '--reason', 'test');
      if (set.status === 0 || JSON.stringify(read(id)) !== before) failures.push(`${id} set: expected refusal and unchanged board; observed status=${set.status} stderr=${set.stderr}`);
    }
    // Independent fault cells exercise the shipped door, including its historical ledger.
    for (const [probe, , replacement, label] of probes) {
      const rows = (change: object) => {
        writeFileSync(file, JSON.stringify({ expected: read(probe), event: `A revised event for ${probe.toLowerCase()}`, leaving: 'none', author: 'google', checker: 'openai', verdict: 'accept', ...change }));
        return cli('rows', probe, '--file', file);
      };
      const initial = JSON.stringify(read(probe));
      if (label === 'stricter') {
        const r = rows({ edge: replacement });
        if (r.status !== 0 || read(probe).edges[0]?.case !== replacement) failures.push(`${label}: expected stricter rewrite accepted; observed ${r.status} ${r.stderr}`);
        continue;
      }
      if (label === 'history') {
        writeFileSync(decision, `2026-12-26T00:00:00Z\tNO-EDGE-${probe}\tapproved\tDIRECTOR\tDIRECTOR\n`);
        const r = rows({ edge: replacement });
        writeFileSync(decision, '2026-12-26T00:00:00Z\tNO-EDGE-OTHER\tapproved\tDIRECTOR\tDIRECTOR\n');
        if (r.status !== 0 || read(probe).edges[0]?.case !== replacement) { failures.push(`${label}: expected approved first rewrite accepted; observed ${r.status} ${r.stderr}`); continue; }
      }
      if (label === 'two-step' || label === 'refusal softened') {
        const r = rows({ edge: replacement });
        if (label === 'refusal softened' && (r.status === 0 || JSON.stringify(read(probe)) !== initial || !(r.stderr as string).includes('DIRECTOR'))) failures.push(`${label}: expected refusal, unchanged contract and DIRECTOR guidance; observed ${r.status} unchanged=${JSON.stringify(read(probe)) === initial} ${r.stderr}`);
        if (label === 'two-step' && r.status !== 0 && (!(r.stderr as string).includes('DIRECTOR') || JSON.stringify(read(probe)) !== initial)) failures.push(`${label} rewrite: expected refusal with DIRECTOR guidance and unchanged contract, or acceptance; observed ${r.status} ${r.stderr}`);
      }
      if (label !== 'refusal softened') {
        const before = JSON.stringify(read(probe)), r = rows({ noEdge: 'no boundary', boundary: 'none' });
        if (r.status === 0 || JSON.stringify(read(probe)) !== before || !(r.stderr as string).includes('DIRECTOR')) failures.push(`${label}: expected removal refused with DIRECTOR guidance and unchanged contract; observed ${r.status} unchanged=${JSON.stringify(read(probe)) === before} ${r.stderr}`);
      }
    }
    if (failures.length) return simWorldFailure(failures.join(' | '));
    const filler = ask('FILLER');
    if (filler.status !== 0 || read('FILLER').edges.length) return simWorldFailure(`filler: expected accepted empty edge; observed ${filler.status} ${filler.stderr}`);
    const id = cases[0][0], original = JSON.stringify(read(id));
    writeFileSync(decision, `2026-12-26T00:00:00Z\tNO-EDGE-${id}\tapproved\tDIRECTOR\tDIRECTOR\n`);
    const approved = ask(id);
    if (approved.status !== 0 || read(id).edges.length) return simWorldFailure(`approval: expected accepted empty edge; observed ${approved.status} ${approved.stderr}`);
    const undo = cli('rows', id, '--undo');
    if (undo.status !== 0 || JSON.stringify(read(id)) !== original) return simWorldFailure(`undo: expected original contract; observed ${undo.status} ${undo.stderr}`);
    ctx.recorder.event('named-boundary.checked', { cells: cases.length }); return { ok: true };
  },
}];
