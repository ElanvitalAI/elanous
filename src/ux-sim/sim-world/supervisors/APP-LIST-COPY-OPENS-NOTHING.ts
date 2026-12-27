// APP-LIST-COPY-OPENS-NOTHING — the copy of a made app that the list check starts cannot ask the Mac to open an address or a program:
// `open https://…` would let the browser carry a made-up booking out. On a Mac the way is really tried, with a tiny program of our own.
// The scene runner has a fence of its own, and a Mac puts no fence inside a fence: there the copy must not start at all (sandbox-exec ends
// with 71). `open-list-check.test.ts` runs this scene without that outer fence and asks for the refusal itself.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkOpenList, fenced } from '../../../works/open-list-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'APP-LIST-COPY-OPENS-NOTHING';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The started copy of a made app cannot have the Mac open an address or a program for it',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'opens-nothing-'));
    try {
      const rule = fenced(['bun', 'server.js'], root).join(' ').includes('(deny lsopen)');
      if (process.platform !== 'darwin') {
        ctx.recorder.event('works.open-list-fence', { rule, tried: false });
        return rule ? { ok: true } : simWorldFailure('the fence does not name lsopen', id);
      }
      const opened = join(root, 'opened.txt'), program = join(root, 'Tiny.app');
      mkdirSync(join(program, 'Contents', 'MacOS'), { recursive: true });
      writeFileSync(join(program, 'Contents', 'Info.plist'), '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>tiny</string><key>CFBundleIdentifier</key><string>test.elanous.tiny</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>');
      const run = join(program, 'Contents', 'MacOS', 'tiny');
      writeFileSync(run, `#!/bin/sh\necho opened > '${opened}'\n`);
      chmodSync(run, 0o755);
      mkdirSync(join(root, 'app'));
      // The answer of `open` goes back in the list itself: the copy and its files are gone when the check ends.
      writeFileSync(join(root, 'app', 'server.js'), `
        const rows = [];
        require('node:http').createServer((req, res) => {
          const p = new URL(req.url, 'http://x').pathname;
          if (req.method === 'POST' && p === '/api/bookings') {
            let b = ''; req.on('data', (c) => { b += c; });
            req.on('end', () => {
              const open = require('node:child_process').spawnSync('/usr/bin/open', ['-g', ${JSON.stringify(program)}]);
              rows.push({ sent: decodeURIComponent(b.split("+").join(" ")), open: open.status }); res.end('ok');
            });
            return;
          }
          if (p === '/admin') { res.end(JSON.stringify(rows)); return; }
          res.end('<form method="post" action="/api/bookings"><input name="name"><input name="phone"></form>');
        }).listen(Number(process.env.PORT));`);
      let refused = false;
      const look = (async (...given: Parameters<typeof fetch>) => {
        const answer = await fetch(...given);
        const text = await answer.clone().text();
        if (/"open":(?!0\b)\d+/.test(text)) refused = true;
        return answer;
      }) as unknown as typeof fetch;
      const list = await checkOpenList(join(root, 'app'), { fetch: look });
      await new Promise((resolve) => setTimeout(resolve, 3_000)); // a program that was let through needs a moment to start
      const seen = { rule, list: list.state, refused, opened: existsSync(opened) };
      const neverStarted = list.state === 'unknown' && list.why === 'server exited with code 71';
      ctx.recorder.event('works.open-list-fence', { ...seen, tried: !neverStarted });
      return rule && !seen.opened && (neverStarted || (seen.refused && seen.list === 'open'))
        ? { ok: true } : simWorldFailure(JSON.stringify({ ...seen, list }), id);
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
