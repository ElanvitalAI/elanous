// APP-LIST-READ-NOT-STARTED — on Windows and Linux a made app is never started for the check, so no made-up booking goes out;
// its source alone still shows a list that anybody can read, and a locked or a plain page is not called open.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkOpenList } from '../../../works/open-list-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'APP-LIST-READ-NOT-STARTED';
const app = (list: string, mark: string): string => `
  require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'started');
  const rows = [];
  require('node:http').createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (req.method === 'POST' && p === '/api/bookings') { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { rows.push(JSON.parse(b)); res.end('ok'); }); return; }
    ${list}
    res.end('<form method="post"><input name="name"><input name="phone"></form>');
  }).listen(Number(process.env.PORT));`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Where a made app may not be started its source is read: an open list is found, and nothing is sent',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'read-list-'));
    const mark = join(root, 'started.txt');
    const said = async (name: string, list: string, ask?: (system: string, user: string) => Promise<string>) => {
      const dir = join(root, name);
      mkdirSync(dir);
      writeFileSync(join(dir, 'server.js'), app(list, mark));
      const never = (async () => { throw new Error('nothing may be sent'); }) as unknown as typeof fetch;
      return checkOpenList(dir, { mayStart: false, fetch: never, ...(ask ? { ask } : {}) });
    };
    try {
      const page = "if (p === '/admin') { res.end(rows.map((r) => r.name + r.phone).join('<br>')); return; }";
      const lock = "if (p === '/admin') { if (req.headers['x-password'] !== process.env.ADMIN_PASSWORD) { res.statusCode = 401; res.end(); return; } res.end(JSON.stringify(rows)); return; }";
      const seen = {
        open: await said('open', page),
        lockedAlone: (await said('locked-alone', lock)).state,
        lockedByBoth: (await said('locked-both', lock, async () => '{"open":[],"sure":true}')).state,
        unsure: (await said('unsure', lock, async () => 'I cannot tell')).state,
        started: existsSync(mark),
      };
      ctx.recorder.event('works.open-list-read', seen);
      return JSON.stringify(seen) === JSON.stringify({ open: { state: 'open', at: ['/admin'] }, lockedAlone: 'unknown', lockedByBoth: 'locked', unsure: 'unknown', started: false })
        ? { ok: true } : simWorldFailure(JSON.stringify(seen), id);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
