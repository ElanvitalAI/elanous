// Synthetic filesystem pressure and relay events enter the real spot heartbeat.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd):
// n/a — this cell adds no detached mission process or lifecycle supervisor.
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSpotHeartbeat } from '../../../kit/compute-grant/spot-cell.js';
import { createSpotHeal } from '../../../kit/compute-grant/spot-heal.js';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { spotRequest, spotStatus } from '../../../kit/compute-grant/spot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function proveLocalHeal(root: string) {
  const home = join(root, 'home'), state = join(root, 'state');
  const done = join(state, 'jobs/job-completed'), active = join(state, 'jobs/job-active');
  const other = join(root, 'other-job');
  for (const dir of [done, active, other, join(home, '.local/share/elanous/spot-heal')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(done, '.completed'), '');
  symlinkSync(other, join(state, 'jobs/job-link'));
  writeFileSync(join(other, '.completed'), '');
  // A real executable is restored and re-probed; no installer/network mock claims GREEN.
  copyFileSync(process.execPath, join(home, '.local/share/elanous/spot-heal/bun'));
  const heal = createSpotHeal({ root: state, home, used: () => existsSync(done) ? 99 : 1 });
  const db = new GrantStore(':memory:').db;
  const p = loadGrantPolicy().spot!;
  const token = 'est_' + 'a'.repeat(64), document = JSON.stringify({ instanceId: 'synthetic-cell' });
  let now = Date.now(), beats = 0, pulls = 0;
  db.run('INSERT INTO expected_cells(instance,launch,created,lease,token_sha256,document,expires) VALUES(?,?,?,?,?,?,?)',
    ['synthetic-cell', JSON.stringify({ instanceId: 'synthetic-cell' }), now, now + 60000, sha256(token), sha256(document), now + 60000]);
  const send = async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/document')) return new Response(document);
    if (path.includes('/latest/')) return new Response('synthetic-identity');
    if (path.endsWith('/nonce')) return Response.json({ nonce: 'synthetic' });
    if (path.endsWith('/hello')) return Response.json({ token, expires: now + 60000, heartbeatMs: 1 });
    if (path.endsWith('/lease')) { pulls++; return Response.json(null); }
    if (!path.endsWith('/heartbeat')) throw Error('Unexpected network door');
    beats++;
    if (beats === 2) return new Response(null, { status: 503 });
    if (beats === 5) db.run('UPDATE expected_cells SET expires=0');
    return spotRequest(db, p, 'heartbeat', new Request(url, init), JSON.parse(String(init.body)), now);
  };
  try {
    const base = new URL('https://relay.invalid').origin;
    let retired = false;
    try { await runSpotHeartbeat(base, base + '/v1/spot/nonce', send, {
      heal, now: () => now, sleep: async () => { now++; await Bun.sleep(1); }, notice: () => undefined,
    }); } catch (error) {
      if (!(error instanceof Error) || error.message !== 'Spot authorization refused') throw error;
      retired = true;
    }
    const rows = spotStatus(db, p, 'synthetic-cell', now).heal;
    const audit = readFileSync(join(state, 'heal-actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    return { retired, rows, results: audit.map(r => `${r.gap}:${r.result}`), beats, pulls,
      cleaned: !existsSync(done), activePreserved: existsSync(active), otherPreserved: existsSync(other),
      runtimeRestored: existsSync(join(home, '.bun/bin/bun')) };
  } finally { db.close(); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-SELF-HEAL-LOCAL-PROOF',
  title: 'Local scratch and runtime recovery, relay lease renewal and denied lease retirement',
  async run(ctx) {
    const got = await proveLocalHeal(ctx.universeRoot);
    ctx.recorder.event('spot-local-heal', got);
    return got.retired && got.cleaned && got.runtimeRestored && got.activePreserved && got.otherPreserved && got.beats === 5
      && JSON.stringify(got.results) === JSON.stringify(['disk:GREEN', 'runtime:GREEN', 'lease:RED', 'lease:GREEN', 'lease:retire'])
      && got.rows.length === 3 ? { ok: true } : simWorldFailure(JSON.stringify(got));
  },
}];
