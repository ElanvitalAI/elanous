import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { capsuleRepoContext } from '../../loop-agent/v3/scale-dispatch.js';
import { snapshotPath } from '../gh-governor/open-pr-snapshot.js';
import { submit } from './index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from './live.js';

test('CUSTOMER-NAMES-LAST-GOOD-COPY desk: a listed name in the title ends the check before a server is asked · a corrected title is checked · no list stops nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-names-'));
  try {
    const list = join(root, 'land-graph', 'customer-names.txt'), head = 'a'.repeat(40), now = Date.now(), store = liveDeskStore(root);
    mkdirSync(dirname(list), { recursive: true });
    const slug = capsuleRepoContext().env?.GH_REPO ?? null, prs = snapshotPath(root, { slug });
    const check = (title: string, merged?: string) => {
      mkdirSync(dirname(prs), { recursive: true });
      writeFileSync(prs, JSON.stringify({ v: 1, slug, fetchedAt: now, askedAt: now, by: 1, prs: [{ number: 7, headRefOid: head, title }] }));
      const { job } = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'OP', params: { pr: '7', head, ...(merged ? { merged } : {}) } }, now);
      store.write({ ...store.read(job.key)!, status: 'running', host: 'server-a', startedAt: new Date(now).toISOString() });
      let asked = 0;
      const refuse = () => { asked++; return { rc: 255, stdout: '', stderr: '' }; };
      const done = runJobOnce(root, job.key, () => now, { pregateBoundary: { seatState: root, pull: false, runner: { local: refuse, ssh: refuse } as never }, onPregateLightDone() {} });
      const why = done?.result?.why ?? '';
      store.write({ ...store.read(job.key)!, status: 'cancelled' });
      return { named: why.startsWith('customer-name: title customer #1') && !/Zorpli/u.test(why), asked: asked > 0 };
    };
    expect(check('Fix FictionalZorpli')).toEqual({ named: false, asked: true }); // no list, no copy
    writeFileSync(list, 'FictionalZorpli\n');
    expect(check('Fix FictionalZorpli')).toEqual({ named: true, asked: false });
    rmSync(list);
    expect(check('Fix FictionalZorpli')).toEqual({ named: true, asked: false }); // the last good copy
    expect(check('Fix the page')).toEqual({ named: false, asked: true });
    expect(check('Fix FictionalZorpli', 'true')).toEqual({ named: false, asked: true }); // landed already: nothing left to keep out
    expect(existsSync(join(root, 'RES', 'evidence', 'PREGATE-RED'))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
