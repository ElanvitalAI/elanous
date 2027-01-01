// The real ledger doors must reuse the cached rows and serialize decisions across processes.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readResourceLedger, readResourceLedgerShared, recordWorldEventsWith, resetResourceLedgerCache } from '../../../resource-ledger/resource-ledger.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

const ledgerModule = new URL('../../../resource-ledger/resource-ledger.ts', import.meta.url).pathname;
const row = (host: string): WorldLedgerEvent => ({ event: 'world-actor', at: '2026-12-22T19:11:00.000Z', by: 'sim', actor: { id: `vm:${host}`, kind: 'vm', mode: 'owner', host, meta: {} } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-DECIDES-WITHOUT-A-COPY',
  title: 'Ledger writes reuse events and preserve concurrent lines',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'ledger.jsonl');
    writeFileSync(path, `${JSON.stringify(row('initial'))}\n`);
    resetResourceLedgerCache();
    const original = readResourceLedgerShared(path);
    const same: boolean[] = [];
    for (const name of ['first', 'second']) {
      recordWorldEventsWith(path, events => { same.push(events[0] === original[0]); return [row(name)]; });
    }
    ctx.recorder.event('shared-rows', { same });
    deepStrictEqual(same, [true, true]);
    deepStrictEqual(readResourceLedger(path).map(e => e.event === 'world-actor' ? e.actor.host : ''), ['initial', 'first', 'second']);
    const torn = `${JSON.stringify(row('intact'))}\n{"event":`;
    writeFileSync(path, torn);
    let refused = false;
    try { recordWorldEventsWith(path, () => [row('must-not-appear')]); } catch { refused = true; }
    ctx.recorder.event('cut-line', { refused, unchanged: readFileSync(path, 'utf8') === torn });
    deepStrictEqual([refused, readFileSync(path, 'utf8')], [true, torn]);

    const shared = join(ctx.universeRoot, 'concurrent.jsonl'), go = join(ctx.universeRoot, 'go');
    writeFileSync(shared, '');
    const code = `const {existsSync,writeFileSync}=require('node:fs');
      const {recordWorldEventsWith}=require(${JSON.stringify(ledgerModule)});
      const [path,go,name]=process.argv.slice(1); writeFileSync(go+'-'+name,'ready');
      const deadline=Date.now()+10000; while(!existsSync(go)){if(Date.now()>deadline) throw Error('start timeout'); Bun.sleepSync(2)}
      for(let i=0;i<20;i++){ recordWorldEventsWith(path, events => [{event:'world-actor',at:'2026-12-22T19:11:00.000Z',by:name,actor:{id:'vm:n-'+events.length,kind:'vm',mode:'owner',host:'n-'+events.length,meta:{}}}]); Bun.sleepSync(5); }`;
    const start = (name: string) => new Promise<{code: number | null; error: string}>(resolve => {
      const child = spawn(process.execPath, ['-e', code, shared, go, name], { stdio: ['ignore', 'ignore', 'pipe'] });
      let error = ''; child.stderr.on('data', chunk => { error += String(chunk); });
      const timer = setTimeout(() => { error += 'writer timeout'; child.kill(); }, 15000);
      child.on('error', e => { clearTimeout(timer); resolve({ code: null, error: e.message }); });
      child.on('close', code => { clearTimeout(timer); resolve({ code, error }); });
    });
    const children = [start('a'), start('b')];
    const deadline = Date.now() + 10000;
    while (!existsSync(`${go}-a`) || !existsSync(`${go}-b`)) {
      if (Date.now() > deadline) throw new Error('writers did not become ready');
      await new Promise(r => setTimeout(r, 5));
    }
    writeFileSync(go, 'go');
    const ended = await Promise.all(children);
    const lines = readFileSync(shared, 'utf8').trimEnd().split('\n');
    const rows = readResourceLedger(shared);
    const hosts = rows.map(e => e.event === 'world-actor' ? e.actor.host : 'unexpected');
    const authors = rows.map(e => e.event === 'world-actor' ? e.by : 'unexpected');
    const switches = authors.slice(1).filter((author, i) => author !== authors[i]).length;
    ctx.recorder.event('concurrent-writes', { ended, lines: lines.length, hosts, switches });
    deepStrictEqual(ended, [{ code: 0, error: '' }, { code: 0, error: '' }]);
    deepStrictEqual(lines.length, 40);
    deepStrictEqual(hosts, Array.from({ length: 40 }, (_, i) => `n-${i}`));
    deepStrictEqual(authors.filter(a => a === 'a').length, 20);
    deepStrictEqual(authors.filter(a => a === 'b').length, 20);
    ok(switches > 1, 'writers did not overlap');
    return { ok: true };
  },
}];
