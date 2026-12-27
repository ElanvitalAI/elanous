// Partial evidence: successful and unchanged t1 runs retain individual stage timings.
import { Database } from 'bun:sqlite';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-SURVIVAL-BACKUP-T1-SHORTER-RUN',
  title: 'Record t1 backup stage timings',
  async run(ctx) {
    const root = join(ctx.universeRoot, `backup-${ctx.seed}`);
    const src = join(root, 'source');
    mkdirSync(join(src, 'decisions'), { recursive: true });
    writeFileSync(join(src, 'decisions', 'policy.json'), '{"version":1}\n');
    const sourceDb = new Database(join(src, 'state.sqlite'));
    sourceDb.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE records (v TEXT); INSERT INTO records VALUES ('first')");
    const graph = join(root, 'graph.json');
    writeFileSync(graph, JSON.stringify([
      { host: 'fixture', path: 'decisions', tags: ['backup', 't1', 'path'] },
      { host: 'fixture', path: 'state.sqlite', tags: ['backup', 't1', 'sqlite'] },
    ]));
    const env = { ...process.env, HOME: root, HQ_BACKUP_SRC: src, HQ_BACKUP_HQ: join(root, 'hq'),
      HQ_BACKUP_GRAPH_FILE: graph, HQ_BACKUP_LOCAL_MODE: '1', HQ_BACKUP_WORK: join(root, 'work'),
      HQ_BACKUP_STANDBY_ROOT: join(root, 'standby'), HQ_BACKUP_MIRROR: join(root, 'mirror') };
    for (let i = 0; i < 2; i++) {
      const result = spawnSync('bash', [resolve('scripts/hq-survival-backup.sh'), 't1'], { env, encoding: 'utf8', timeout: 60000 });
      assert.equal(result.status, 0, result.stderr);
    }
    const rows = readFileSync(join(root, 'work', 'LEDGER.tsv'), 'utf8').trim().split('\n');
    assert.equal(rows.length, 3);
    assert.match(rows[1]!, /\tOK\t.*timings=snapshot:state.sqlite:\d+s,stage:\d+s,config-redaction:\d+s,hash:\d+s,push:\d+s,apply:\d+s/);
    assert.match(rows[2]!, /\tSAME-CONTENT\t.*timings=snapshot:state.sqlite:\d+s,stage:\d+s,config-redaction:\d+s,hash:\d+s/);
    assert.equal(readFileSync(join(root, 'mirror', 'decisions', 'policy.json'), 'utf8'), '{"version":1}\n');
    writeFileSync(join(src, 'decisions', 'policy.json'), '{"version":2}\n');
    const run = () => {
      const result = spawnSync('bash', [resolve('scripts/hq-survival-backup.sh'), 't1'], { env, encoding: 'utf8', timeout: 60000 });
      assert.equal(result.status, 0, result.stderr);
    };
    run();
    const generations = readdirSync(join(root, 'standby', 't1')).filter(n => n !== 'latest').sort();
    assert.equal(generations.length, 2);
    assert.equal(statSync(join(root, 'standby', 't1', generations[0]!, 'elanous', 'state.sqlite')).ino,
      statSync(join(root, 'standby', 't1', generations[1]!, 'elanous', 'state.sqlite')).ino);
    sourceDb.exec("INSERT INTO records VALUES ('second')");
    run();
    const restored = new Database(join(root, 'mirror', 'state.sqlite'), { readonly: true });
    try { assert.deepEqual(restored.query('SELECT v FROM records ORDER BY rowid').values(), [['first'], ['second']]); }
    finally { restored.close(); sourceDb.close(); }
    ctx.recorder.event('backup.stage-timings', { rows, incremental: 'unchanged database linked; WAL update restored' });
    return { ok: true };
  },
}];
