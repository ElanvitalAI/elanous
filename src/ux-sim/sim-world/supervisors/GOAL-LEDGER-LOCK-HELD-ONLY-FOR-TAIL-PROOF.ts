// LEDGER-LOCK-HELD-ONLY-FOR-TAIL — 12-23 04:11: a new server's enrollment gave up on the ledger lock after 240 tries (~6 s). Every
// read-decide-append door read the whole 116 MB ledger inside the lock and held it for up to 10 s. Real: the ledger file, its lock, a
// second process that writes while the first one waits. Stand-in: the size of the ledger.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { appendFileSync, existsSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { decideWorldEvents, readResourceLedger, readResourceLedgerShared, recordLlmPolicyEvent, recordWorldEventsWith, resetResourceLedgerCache,
  type ResourceLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import type { LlmPolicyLedgerEvent } from '../../../resource-ledger/llm-policy-events.js';
import type { WorldLedgerEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { SimWorldScenario } from '../types.js';

const LEDGER = new URL('../../../resource-ledger/resource-ledger.ts', import.meta.url).pathname;
const row = (host: string): WorldLedgerEvent => ({ event: 'world-actor', at: '2026-12-22T19:11:00.000Z', by: 'sim', // not-policy: fixture
  actor: { id: `vm:${host}`, kind: 'vm', mode: 'owner', host, meta: { note: 'x'.repeat(200) } } }); // not-policy: fixture
const line = (host: string): string => `${JSON.stringify(row(host))}\n`;
const hosts = (events: readonly ResourceLedgerEvent[]): string[] => events.flatMap(e => e.event === 'world-actor' ? [e.actor.host ?? ''] : []);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LEDGER-LOCK-HELD-ONLY-FOR-TAIL-PROOF',
  title: 'A writer holds the ledger lock for the new lines only, and still decides on every earlier write',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'events.jsonl');
    writeFileSync(path, Array.from({ length: 40_000 }, (_, i) => line(`old-${i}`)).join('')); // not-policy: fixture size
    // C1 the lock is taken after the whole ledger is read: far less than one whole read passes between the lock and the decision
    const t0 = performance.now(); readResourceLedger(path); const wholeMs = performance.now() - t0;
    resetResourceLedgerCache();
    let heldMs = Number.POSITIVE_INFINITY, seen = 0;
    recordWorldEventsWith(path, events => { heldMs = Date.now() - statSync(`${path}.lock`).mtimeMs; seen = events.length; return [row('first')]; });
    ctx.recorder.event('hold', { shorterThanHalfAWholeRead: heldMs < wholeMs / 2, seen });
    ok(heldMs < wholeMs / 2, `held ${heldMs} ms, a whole read is ${wholeMs} ms`);
    deepStrictEqual(seen, 40_000); // not-policy: fixture size

    // C2 another process holds the lock, writes, and lets go while this one waits: the decision sees that write
    const peer = spawn('sh', ['-c', 'read go; sleep 0.3; printf "%s" "$ROW" >> "$LEDGER"; rm "$LEDGER.lock"'], {
      env: { ...process.env, ROW: line('peer'), LEDGER: path }, stdio: ['pipe', 'ignore', 'ignore'] });
    writeFileSync(`${path}.lock`, String(peer.pid));
    peer.stdin.end('go\n'); await new Promise(r => setTimeout(r, 100)); // not-policy: the pipe is flushed before the wait blocks this thread
    let afterPeer: string[] = [];
    recordWorldEventsWith(path, events => { afterPeer = hosts(events).slice(-2); return hosts(events).includes('peer') ? [] : [row('peer')]; });
    ctx.recorder.event('peer', { afterPeer });
    deepStrictEqual(afterPeer, ['first', 'peer']);
    deepStrictEqual(hosts(readResourceLedger(path)).filter(h => h === 'peer').length, 1);

    // E1 the ledger is compacted (another file under the same name): the decision is made on the new file, never on the remembered one
    writeFileSync(`${path}.next`, line('kept')); renameSync(`${path}.next`, path);
    let compacted: string[] = [];
    recordWorldEventsWith(path, events => { compacted = hosts(events); return [row('after')]; });
    ctx.recorder.event('compacted', { compacted });
    deepStrictEqual(compacted, ['kept']);

    // E2 a door that searches from the end leaves the shared rows in order: a clear finds its override, and the next read is unchanged
    const at = '2026-12-22T19:12:00.000Z', until = '2026-12-22T20:12:00.000Z';
    const set = { event: 'llm-override', op: 'set', id: 'ov-1', at, by: 'OP', scope: 'openai-codex:default', action: 'credits_allow', until, why: 'sim' } as unknown as LlmPolicyLedgerEvent;
    const clear = { event: 'llm-override', op: 'clear', id: 'ov-1', at, by: 'OP', why: 'sim' } as unknown as LlmPolicyLedgerEvent;
    recordLlmPolicyEvent(set, path); recordLlmPolicyEvent(clear, path);
    ctx.recorder.event('order', { kinds: readResourceLedgerShared(path).map(e => e.event) });
    deepStrictEqual(readResourceLedgerShared(path).map(e => e.event), readResourceLedger(path).map(e => e.event));

    // E3 the rows are the shared ones, not a copy: an edit is refused, nobody sees one, and nothing is written
    const edit = (change: (events: ResourceLedgerEvent[]) => unknown): boolean => { try { recordWorldEventsWith(path, events => { change(events as ResourceLedgerEvent[]); return [row('edited')]; }); return false; } catch { return true; } };
    const edits = [edit(events => events.reverse()), edit(events => { const e = events[0]!; if (e.event === 'world-actor') e.actor.host = 'mine'; })];
    let same = false; recordWorldEventsWith(path, events => { same = events === readResourceLedgerShared(path); return []; });
    ctx.recorder.event('shared', { edits, same, rows: hosts(readResourceLedgerShared(path)) });
    deepStrictEqual([edits, same, hosts(readResourceLedgerShared(path))], [[true, true], true, ['kept', 'after']]);

    // E4 the ledger is replaced while a writer waits for the lock: it decides on the new file
    const mover = spawn('sh', ['-c', 'read go; sleep 0.3; printf "%s" "$ROW" > "$LEDGER.next"; mv "$LEDGER.next" "$LEDGER"; rm "$LEDGER.lock"'], {
      env: { ...process.env, ROW: line('moved'), LEDGER: path }, stdio: ['pipe', 'ignore', 'ignore'] });
    writeFileSync(`${path}.lock`, String(mover.pid));
    mover.stdin.end('go\n'); await new Promise(r => setTimeout(r, 100)); // not-policy: the pipe is flushed before the wait blocks this thread
    let moved: string[] = [];
    recordWorldEventsWith(path, events => { moved = hosts(events); return []; });
    ctx.recorder.event('replaced-while-waiting', { moved });
    deepStrictEqual(moved, ['moved']);

    // E5 a last line without its newline is closed before the next row; a cut-off one refuses the write and stays as it was
    writeFileSync(path, line('whole').trimEnd());
    recordWorldEventsWith(path, () => [row('next')]);
    deepStrictEqual(hosts(readResourceLedger(path)), ['whole', 'next']);
    appendFileSync(path, line('torn').slice(0, 40)); // not-policy: fixture
    const size = statSync(path).size;
    let refused = '';
    try { recordWorldEventsWith(path, () => [row('glued')]); } catch (e) { refused = (e as Error).message; }
    ctx.recorder.event('torn', { refused, untouched: statSync(path).size === size });
    ok(refused.includes('incomplete last line') && statSync(path).size === size, refused);

    // E6 the very first line is cut off, in a new process and right after a longer ledger was read: nothing is written behind the fragment
    const first: { bytes: number; refused: boolean }[] = [];
    for (const remembered of [false, true]) {
      writeFileSync(path, line('longer')); readResourceLedgerShared(path);
      if (!remembered) resetResourceLedgerCache();
      const cut = line('torn').slice(0, 40); // not-policy: fixture
      writeFileSync(path, cut);
      let said = '';
      try { recordWorldEventsWith(path, () => [row('glued')]); } catch (e) { said = (e as Error).message; }
      first.push({ bytes: statSync(path).size - cut.length, refused: said.includes('incomplete last line') });
    }
    ctx.recorder.event('torn-first-line', { first });
    deepStrictEqual(first, [{ bytes: 0, refused: true }, { bytes: 0, refused: true }]);

    // E7 two processes write through the two doors at the same time. Each row is numbered by the rows its decision saw: a lost row leaves
    //    a gap, and a decision on an old reading repeats a number.
    const TURNS = 40; // not-policy: fixture
    const shared = join(ctx.universeRoot, 'shared.jsonl'), go = join(ctx.universeRoot, 'go');
    writeFileSync(shared, line('old').repeat(2000)); // not-policy: fixture size
    const writer = (name: string, door: 'recordWorldEventsWith' | 'recordAllocEventsWith') => new Promise<string>(done => {
      const code = `const { existsSync, writeFileSync } = require('node:fs'); const door = require(${JSON.stringify(LEDGER)}).${door};
        const [path, go] = ${JSON.stringify([shared, go])}; writeFileSync(go + '-${name}', ''); while (!existsSync(go)) Bun.sleepSync(2);
        for (let i = 0; i < ${TURNS}; i++) door(path, events => { const n = events.filter(e => String(e.actor?.host).startsWith('n-')).length;
          return [{ event: 'world-actor', at: '2026-12-22T19:11:00.000Z', by: '${name}', actor: { id: 'vm:n-' + n, kind: 'vm', mode: 'owner', host: 'n-' + n, meta: {} } }]; }), Bun.sleepSync(10);`;
      const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
      child.stderr.on('data', (d: Buffer) => { err += d; }); child.on('close', rc => done(rc === 0 ? 'ok' : err.slice(-300))); // not-policy: tail of an error
    });
    const both = [writer('a', 'recordWorldEventsWith'), writer('b', 'recordAllocEventsWith')];
    while (!existsSync(`${go}-a`) || !existsSync(`${go}-b`)) await new Promise(r => setTimeout(r, 5)); // not-policy: both have loaded
    writeFileSync(go, '');
    const ended = await Promise.all(both), rows = readResourceLedger(shared).flatMap(e => e.event === 'world-actor' && e.actor.host!.startsWith('n-') ? [e] : []);
    const turns = rows.filter((e, i) => i > 0 && e.by !== rows[i - 1]!.by).length;
    ctx.recorder.event('two-processes', { ended, rows: rows.length, overlapped: turns > 1 });
    deepStrictEqual(ended, ['ok', 'ok']);
    deepStrictEqual(rows.map(e => e.actor.host), Array.from({ length: 2 * TURNS }, (_, i) => `n-${i}`));
    ok(turns > 1, 'the two writers never overlapped');

    // C3 a door that only reads world rows decides before the lock. A row of another kind in between changes nothing; a world row does.
    writeFileSync(path, line('kept')); resetResourceLedgerCache();
    const built = (between: () => void): { free: boolean; saw: string[] }[] => {
      const runs: { free: boolean; saw: string[] }[] = [];
      decideWorldEvents(path, events => { runs.push({ free: !existsSync(`${path}.lock`), saw: hosts(events) }); if (runs.length === 1) between(); return [row(`d${runs.length}`)]; });
      return runs;
    };
    const alone = built(() => {}), other = built(() => recordLlmPolicyEvent(set, path)), world = built(() => recordWorldEventsWith(path, () => [row('peer')]));
    ctx.recorder.event('decided-before-the-lock', { alone, other, world });
    deepStrictEqual([alone, other, world], [[{ free: true, saw: ['kept'] }], [{ free: true, saw: ['kept', 'd1'] }],
      [{ free: true, saw: ['kept', 'd1', 'd1'] }, { free: false, saw: ['kept', 'd1', 'd1', 'peer'] }]]);
    deepStrictEqual(hosts(readResourceLedger(path)), ['kept', 'd1', 'd1', 'peer', 'd2']);

    // C4 with no ledger yet the decision is made before the lock too
    writeFileSync(path, ''); resetResourceLedgerCache();
    const empty = built(() => {});
    ctx.recorder.event('decided-on-an-empty-ledger', { empty });
    deepStrictEqual([empty, hosts(readResourceLedger(path))], [[{ free: true, saw: [] }], ['d1']]);

    // C5 the ordinary door keeps its promise to callers that count, push or ask «was I called»: once, inside the lock, and not at all when the write is refused
    const calls: { free: boolean }[] = [], ordinary = (): number => recordWorldEventsWith(path, () => { calls.push({ free: !existsSync(`${path}.lock`) }); return [row('counted')]; }).length;
    writeFileSync(path, line('kept')); resetResourceLedgerCache();
    const wrote = ordinary();
    writeFileSync(path, line('kept') + line('cut').slice(0, -9));
    let refusedAs = ''; try { ordinary(); } catch (e) { refusedAs = (e as Error).message; }
    ctx.recorder.event('the-ordinary-door-runs-once', { calls, wrote, refusedAs });
    deepStrictEqual([calls, wrote, refusedAs.includes('incomplete last line')], [[{ free: false }], 1, true]);
    return { ok: true };
  },
}];
