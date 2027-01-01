import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { checklistHistory } from '../../../release-loop/checklist.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { list } from '../../../release-loop/feature-store.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { askBeforeTurn } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-HISTORY-READ-AT-ONCE',
  title: 'Read stored cell history together while a writer holds the ledger',
  async run({ universeRoot }) {
    setElanousConfigDir(universeRoot);
    try {
      list('0.5.1', '', '0.5.1');
      const path = join(universeRoot, 'release', 'features.sqlite');
      const db = new Database(path);
      const insert = db.query('INSERT INTO events (at, by, feature_id, version, field, released, dev) VALUES (?, ?, ?, ?, ?, ?, ?)');
      // source: CELL-HISTORY-READ-AT-ONCE contract (60-cell turn).
      const ids = Array.from({ length: 60 }, (_, i) => `CELL-${i}`);
      for (const id of ids) {
        insert.run('2026-01-01', 'sim', id, '0.4.0', 'add', '', '0.5.1');
        insert.run('2026-01-02', 'sim', id, '0.5.0', 'set', '', '0.5.1');
      }
      db.close();
      const legacyDir = join(universeRoot, 'release', '0.3.0');
      mkdirSync(legacyDir, { recursive: true });
      writeFileSync(join(legacyDir, 'checklist.json'), JSON.stringify({ version: '0.3.0', released: '', dev: '0.5.1', items: [], history: ids.map(id => ({ at: '2025-01-01', by: 'sim', id, field: 'add', from: null, to: null, released: '', dev: '0.5.1' })) }));
      // Existing history() imports this legacy board; remember the literal result before holding the writer lock.
      assert.deepEqual([...new Set(checklistHistory(ids[0]!).map(row => row.version).reverse())], ['0.5.0', '0.4.0', '0.3.0']);
      // A second, not-yet-imported board must also be visible without a shared write.
      const pendingDir = join(universeRoot, 'release', '0.3.1');
      mkdirSync(pendingDir, { recursive: true });
      writeFileSync(join(pendingDir, 'checklist.json'), JSON.stringify({ version: '0.3.1', released: '', dev: '0.5.1', items: [], history: ids.map(id => ({ at: '2025-02-01', by: 'sim', id, field: 'add', from: null, to: null, released: '', dev: '0.5.1' })) }));
      const w = world(universeRoot, 'turn', { goals: ids.map(id => goal(id, 'verified')), batches: [] });
      const d = w.d('history');
      const live = liveGoalFactPorts(universeRoot);
      d.ports.cellVersionsMany = live.cellVersionsMany;
      d.ports.cellVersions = () => { throw new Error('unexpected individual history read'); };
      const child = Bun.spawn(['bun', '-e', 'const {Database}=require("bun:sqlite"); const d=new Database(process.argv[1]); d.exec("BEGIN IMMEDIATE"); console.log("locked"); setInterval(()=>{},1000);', path], { stdout: 'pipe', stderr: 'pipe' });
      try {
        const ready = await child.stdout.getReader().read();
        assert.equal(new TextDecoder().decode(ready.value).trim(), 'locked');
        const query = Database.prototype.query;
        let reads = 0;
        Database.prototype.query = function (this: Database, ...args: Parameters<typeof query>) {
          if (String(args[0]).includes('SELECT feature_id, version FROM events')) reads++;
          return query.apply(this, args);
        } as typeof query;
        try {
          const ahead = await askBeforeTurn(d);
          assert.equal(reads, 1);
          for (const id of ids) assert.deepEqual(ahead.ports.cellVersions!(id), ['0.5.0', '0.4.0', '0.3.1', '0.3.0']);
        } finally { Database.prototype.query = query; }
      } finally { child.kill(); await child.exited; }
      return { ok: true };
    } finally { resetElanousConfigDir(); }
  },
}];
