import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eraseGuestRequests } from '../../../device-door/erase-guests.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { guestBookKeep } from '../../../exec-requests/guest-book.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function files(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) found[path.slice(root.length + 1)] = readFileSync(path, 'utf8');
      else throw new Error(`Unexpected entry: ${path}`);
    }
  }
  walk(root);
  return found;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-ERASE-AFTERWARDS',
  title: 'Guest erasure removes guest wishes and preserves owner wishes',
  async run(ctx) {
    if (!ctx.universeRoot) return simWorldFailure('Missing isolated universe root');
    const root = mkdtempSync(join(ctx.universeRoot, 'guest-erase-'));
    try {
      for (const dir of ['device-door', 'drawings', 'toasts', 'guest-book', 'graph-runs/guest-book']) mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, 'device-door/guest-day-intervals.json'), JSON.stringify([{ since: '2020-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z' }]));
      const store = new ExecRequestStore(root);
      const guests = ['Guest Alice wishes for a moon.', 'Guest Bea wishes for a star.', 'Guest Cam wishes for a tree.'];
      const owners = ['Owner wishes for a river.', 'Owner wishes for a mountain.'];
      const graphId = 'guest-book';
      const requests = guests.map((text, index) => {
        const item = store.create(text, undefined, 'device');
        item.status = index === 2 ? 'running' : 'done';
        item.seats = [{ seat: 'guest', title: 'guest', status: item.status === 'running' ? 'running' : 'done', graphId, runId: `guest-${index}` }];
        store.save(item);
        for (const path of [`drawings/guest-${index}.svg`, `toasts/guest-${index}.json`, `graph-runs/guest-book/guest-${index}.json`]) writeFileSync(join(root, path), text);
        return item;
      });
      const ownerRequests = owners.map(text => { const item = store.create(text, undefined, 'phone'); item.status = 'done'; store.save(item); return item; });
      for (const [index, text] of [...guests, ...owners].entries()) {
        const runId = index < guests.length ? `guest-${index}` : `owner-${index}`;
        const result = await guestBookKeep({ graphId, runId, nodeId: graphId, stateRoot: root, input: {}, graphInput: { ask: `방명록에 ${text} 남겨 줘` }, outputs: { read: { verdict: 'yes', line: text } } });
        assert.equal(result.ok, true);
      }
      const before = files(root);
      assert.throws(() => eraseGuestRequests(root), /진행 중/);
      assert.deepEqual(files(root), before, 'active wish must leave every file unchanged');
      ctx.recorder.event('active-wish', { refused: true, unchanged: true });
      requests[2].status = 'done'; requests[2].seats[0].status = 'done'; store.save(requests[2]);
      assert.equal(eraseGuestRequests(root), 3);
      const remaining = files(root);
      const contents = Object.values(remaining).join('\n');
      for (const index of [0, 1, 2]) {
        for (const path of [`drawings/guest-${index}.svg`, `toasts/guest-${index}.json`, `graph-runs/guest-book/guest-${index}.json`]) {
          assert.equal(path in remaining, false, `guest artifact remains: ${path}`);
        }
      }
      for (const [index, text] of owners.entries()) {
        assert.equal(contents.includes(text), true, `owner wish missing: ${text}`);
        assert.equal(store.get(ownerRequests[index].id)?.text, text, `owner request missing: ${text}`);
      }
      assert.equal(eraseGuestRequests(root), 0);
      assert.deepEqual(files(root), remaining, 'second erasure changes nothing');
      ctx.recorder.event('guest-erasure', { removed: 3, ownersPreserved: 2, repeat: 0, guestWishesPresent: guests.filter(text => contents.includes(text)) });
      for (const text of guests) assert.equal(contents.includes(text), false, `guest wish remains: ${text}`);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
