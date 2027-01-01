import { afterEach, expect, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { readCards } from './green-triage.js';
import { landedCode, MainUnread, runTriageDoor, type NamedCell } from './green-triage-live.js';

const temps: string[] = [], path = process.env.PATH;
afterEach(() => { process.env.PATH = path; for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true }); });
const fresh = (name: string): string => { const t = mkdtempSync(join(tmpdir(), `${name}-`)); temps.push(t); return t; };

test('main that cannot be read ends the round and judges no cell; a file that is really gone is still said to be gone', async () => {
  const repo = fresh('triage-repo'), git = (...a: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const put = (f: string, t: string): void => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), t); };
  git('init', '-q'); put('src/kit/door.ts', 'export const a = 1;\n'); put('src/kit/old.ts', 'export const b = 1;\n'); git('add', '.'); git('commit', '-qm', 'first');
  put('src/kit/door.ts', 'export const a = 1;\nexport const openTheDoor = (): boolean => true;\n'); put('src/kit/old.ts', 'export const b = 1;\nexport const oldDoor = 2;\n'); git('commit', '-qam', 'the door (#701)');
  git('rm', '-q', 'src/kit/old.ts'); git('commit', '-qm', 'the old one goes (#702)'); const main = git('rev-parse', 'HEAD');

  const proof = { kind: 'sim', ref: 'gg/D', status: 'new' }, items: NamedCell[] = ['FIRST', 'DOOR', 'LAST'].map(id => ({ id, title: `the door of ${id} opens`, status: 'yellow', evidence: 'landed #701', contract: { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim: `the door of ${id} opens`, security4: 'none', proof }], edges: [{ id: 'E1', case: `the lock of ${id}`, expect: 'fixed', proof }], universe: [{ id: 'U1', universe: 'test', event: `somebody opens ${id}`, proof }] } }));
  const root = fresh('triage-root'), a = { root, repo, stampRoot: fresh('triage-stamps'), main, limitMs: 3_600_000, cells: items.map(c => ({ cell: c.id, need: 'write-scene' as const, why: 'no scene', mark: 'm' })) }; // 출처: one hour, more than three made-up answers need
  let n = 0; const asked: string[] = [], replies = ['{"verdict":"words","at":["goal:C1"],"why":"the title and the line do not say the same","next":"write the line again"}', '{"deeper":"the code"}', '{"deeper":"the code"}'];
  const go = () => runTriageDoor(a, items, { now: () => ++n, sleep: async () => {}, ask: text => async () => { asked.push(text); return { reply: replies.shift() ?? '{}', brain: 'agy', sessionId: `session-${++n}`, model: 'sim' }; } });

  // A git whose reading of files fails, and which does everything else.
  const bin = fresh('triage-bin'), real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *"cat-file --batch"|*"cat-file --batch "*) echo "fatal: no memory" >&2; exit 128;; esac\nexec "${real}" "$@"\n`); chmodSync(join(bin, 'git'), 0o755);
  process.env.PATH = `${bin}:${path}`;
  const log = spyOn(debug, 'log'); let lines: unknown[][];
  try {
    expect(await go()).toEqual([expect.objectContaining({ cell: 'FIRST', verdict: 'words' }), { cell: 'DOOR', later: true }, { cell: 'LAST', later: true }]);
    lines = log.mock.calls.filter(c => c[0] === 'kit.grid.triage');
  } finally { log.mockRestore(); }
  expect(lines).toHaveLength(1); expect(JSON.stringify(lines[0])).toContain('no memory');
  expect(readCards(root).map(l => l.cell)).toEqual(['FIRST']); expect(asked).toHaveLength(3); expect(asked.join('')).not.toContain('is not on main any more');
  expect(() => landedCode(repo, main, [701], 50_000)).toThrow(MainUnread); // 출처: more room than both files need

  process.env.PATH = path;
  const read = landedCode(repo, main, [701], 50_000); // 출처: as above
  expect(read.text).toContain('### src/kit/old.ts is not on main any more'); expect(read.text).toContain('2: export const openTheDoor');
});
