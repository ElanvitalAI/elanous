import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const script = String.raw`
import { setElanousConfigDir } from './src/elanous-config-dir.ts';
import { addItem, listChecklist, setItemIfSnapshot, checklistHistory } from './src/release-loop/checklist.ts';
import { settlePostLandCells } from './src/land-graph/post-land-security-settlement.ts';
import { DEFAULT_SECURITY_FU_POLICY } from './src/land-graph/post-land-security-fu.ts';
setElanousConfigDir(process.argv[1]);
const V = '9.9.9', head = 'a'.repeat(40), errors = [];
const want = (label, ok) => { if (!ok) errors.push(label); };
const proof = { kind: 'sim', ref: 'judge/POST-LAND-SCORER-SETTLES-SECURITY4', status: 'new' };
const add = (id, security4 = 'unknown') => addItem(V, { id, title: 'Test cell ' + id, origin: { by: 'machine', via: 'sim' }, contract: { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: 'The result is kept', security4, proof }], edges: [{ id: 'E1', case: 'The result is absent', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'The result is checked', proof }] } });
for (const id of ['CELL-CLEAN', 'CELL-HIT', 'CELL-NORECEIPT', 'CELL-UNREADABLE', 'CELL-DECLARED', 'CELL-BATCHA', 'CELL-BATCHB', 'CELL-BATCHC', 'CELL-BATCHD', 'CELL-BATCHE', 'CELL-BATCHF']) add(id, id === 'CELL-DECLARED' ? 'authz' : 'unknown');
const get = id => listChecklist(V).items.find(c => c.id === id);
const word = id => get(id).contract.core[0].security4;
const run = (ids, files, receipt, findings = []) => {
  const pr = { number: 42, head, base: 'main', draft: false, state: 'MERGED', title: '', author: 'test', files: files ?? [], body: ids.map(id => '칸: ' + id).join('\n') };
  return settlePostLandCells({ pr, version: V, cells: listChecklist(V).items, limit: 5, weights: DEFAULT_SECURITY_FU_POLICY.weights,
    facts: { pr: 42, head, landed: true, files, findings, diffRead: receipt ? { pr: 42, head, diff: 'base..head' } : null },
    write: (v, expected, contract, reason) => setItemIfSnapshot(v, expected.id, { contract, reason }, 'land-graph', expected) });
};
const clean = run(['CELL-CLEAN'], ['src/list.ts'], true);
want('clean scorer settles', clean.written.includes('CELL-CLEAN') && word('CELL-CLEAN') === 'none');
want('reason and undo history', checklistHistory('CELL-CLEAN').some(r => r.field === 'contract' && r.from?.core?.[0]?.security4 === 'unknown' && r.reason?.includes('post-land scorer read the diff of #42@' + head)));
run(['CELL-HIT'], ['src/auth/session.ts'], false); want('auth path', word('CELL-HIT') === 'authz');
run(['CELL-NORECEIPT'], ['src/list.ts'], false); want('no diff receipt', word('CELL-NORECEIPT') === 'unknown');
run(['CELL-UNREADABLE'], null, false); want('unreadable', word('CELL-UNREADABLE') === 'unknown');
run(['CELL-DECLARED'], ['src/list.ts'], true); want('declaration preserved', word('CELL-DECLARED') === 'authz');
const batch = run(['CELL-BATCHA','CELL-BATCHB','CELL-BATCHC','CELL-BATCHD','CELL-BATCHE','CELL-BATCHF'], ['src/list.ts'], true);
want('at most five', batch.written.length === 5 && word('CELL-BATCHF') === 'unknown');
console.log(errors.join('\u2028'));
`;

const run: SimWorldScenario['run'] = async ctx => {
  const p = spawnSync(process.execPath, ['-e', script, ctx.universeRoot], { cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const diff = p.status === 0 ? p.stdout.trim() : p.stderr.slice(-3000);
  return diff ? { ok: false, diff } : { ok: true };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'POST-LAND-SCORER-SETTLES-SECURITY4', title: 'The post-land scorer settles unknown security classes', run }];
