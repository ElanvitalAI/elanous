import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { desktopAtCut, loadSuite, menuEntriesFor } from './desktop-scenario-suite.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const suite = loadSuite();
const layout = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/desktop-app-menu.yaml'), 'utf8'));
const facts = suite.os.map(os => ({ host: os, tags: [suite.hosts[os]!], health: 'healthy' as const, hq: false, paid: false, paidApproved: false }));
const wsl = 'File > Development environment > Linux side (WSL)…';

for (let seed = 1; seed <= 5; seed++) {
  test(`release cut observes missing and forbidden menu entries (seed ${seed})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'desktop-menu-'));
    try {
      const seen: string[] = [];
      const table = await desktopAtCut('abcdef1234', dir, facts, async (_, req) => {
        let menu = menuEntriesFor(req.os, layout);
        if (req.flow === 'menu-two-level') {
          seen.push(req.os);
          menu = req.os === 'win32' ? menu.filter(e => e !== wsl) : [...menu, wsl];
        }
        return { ok: true, frame: `frame-${seed}-${req.os}`, menu };
      });
      expect(table.rows.filter(r => r.flow === 'menu-two-level').map(r => [r.os, r.result, r.failedStep]).sort())
        .toEqual([['darwin', 'fail', 'declared'], ['win32', 'fail', 'declared']]);
      expect(seen.sort()).toEqual(['darwin', 'win32']);
      expect(table.rows.filter(r => r.flow === 'wsl').map(r => r.result)).toEqual(['pass', 'pass']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}
