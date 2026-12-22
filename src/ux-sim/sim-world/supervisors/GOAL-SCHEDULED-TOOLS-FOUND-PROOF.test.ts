// GOAL-SCHEDULED-TOOLS-FOUND-PROOF: the 12-22 regression — a GREEN install after which no scheduled run found gh, aws or gcloud by name.
// The real recipe line hands over the PATH a scheduled run started with; the real watch tick compares two rails.
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { loadRailWatchRollbackPolicy, scheduledToolsSmoke } from '../../../cli/land-rail-watch-cli.js';
import { readRailWatch, tickRailWatch, type RailWatchDeps } from '../../../land-graph/rail-watch.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const A = 'a'.repeat(40), B = 'b'.repeat(40);
const exe = (dir: string, name: string, body = 'exit 0') => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755); };
function world() {
  const root = mkdtempSync(join(tmpdir(), 'scheduled-tools-')); roots.push(root);
  const brew = join(root, 'homebrew'), cron = join(root, 'cron');
  for (const tool of ['gh', 'aws', 'gcloud']) exe(brew, tool);
  // Stands in for the CLI: prints the PATH the recipe handed over, as the installed `land rail-watch` receives it.
  exe(cron, 'bun', `printf %s "$ELANOUS_SCHEDULED_PATH" > "${root}/seen"`);
  const line = (parse(readFileSync(join(import.meta.dir, '../../../../graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>)['land-rail-watch']!.command;
  /** One scheduled run: its own PATH through the recipe, then the CLI with its widened PATH. */
  const scheduled = (path: string) => {
    const r = Bun.spawnSync(['/bin/bash', '-c', line], { env: { PATH: path, ELANOUS_GRAPH_DIR: join(root, 'graphs/triggers') } });
    expect(r.exitCode).toBe(0);
    return scheduledToolsSmoke({ ELANOUS_SCHEDULED_PATH: readFileSync(join(root, 'seen'), 'utf8'), PATH: `${path}:${brew}` });
  };
  return { root, brew, cron, scheduled };
}

test('a build whose scheduled runs lose gh, aws and gcloud raises one card that names them', () => {
  const w = world(); let sha = A, path = `${w.cron}:${w.brew}`; const cards: string[] = [];
  const deps: RailWatchDeps = { stateRoot: w.root, now: () => new Date('2026-12-22T05:20:00Z'), installedSha: () => sha,
    runSmokes: () => [{ id: 'version', ok: true, detail: 'exit 0' }, ...w.scheduled(path)],
    landedBetween: () => [], recipients: ['TC'], post: (_to, body) => { cards.push(body); } };
  expect(tickRailWatch(deps).status).toBe('baseline');
  sha = B; path = `${w.cron}`; // #50289: the light entry no longer widens PATH
  expect(tickRailWatch(deps)).toMatchObject({ status: 'regressed', regressed: ['scheduled-tools'] });
  expect(cards).toHaveLength(1);
  expect(cards[0]).toContain('gh, aws, gcloud');
  expect(readRailWatch(w.root).smoke).toEqual({ version: true, 'scheduled-tools': false });
});

test('a tool the host does not have is not a fault of the build, and a run by hand is not measured', () => {
  const w = world(); rmSync(join(w.brew, 'aws'));
  expect(w.scheduled(`${w.cron}:${w.brew}`)).toEqual([{ id: 'scheduled-tools', ok: true, detail: 'found' }]);
  expect(scheduledToolsSmoke({ PATH: '/usr/bin' })).toEqual([]);
});

for (const on of [false, true]) test(`the rollback switch ${on ? 'on: a confirmed loss goes back to the previous build' : 'off (shipped default): a confirmed loss only raises the card'}`, () => {
  const w = world(); let sha = A, path = `${w.cron}:${w.brew}`, rollbacks = 0, version = true; const cards: string[] = [];
  const shipped = { ...loadRailWatchRollbackPolicy()!, auto: true };
  expect(shipped.cardOnly).toEqual(['scheduled-tools']);
  const deps: RailWatchDeps = { stateRoot: w.root, now: () => new Date('2026-12-22T05:20:00Z'), installedSha: () => sha,
    runSmokes: () => [{ id: 'version', ok: version, detail: version ? 'exit 0' : 'exit 1' }, ...w.scheduled(path)], installSource: () => 'rail-edge',
    rollbackPolicy: on ? { ...shipped, cardOnly: [] } : shipped, rollback: () => { rollbacks++; sha = A; return { ok: true, to: A }; },
    landedBetween: () => [], recipients: ['TC'], post: (_to, body) => { cards.push(body); } };
  tickRailWatch(deps);
  sha = B; path = w.cron;
  expect(tickRailWatch(deps).status).toBe(on ? 'rolled-back' : 'regressed');
  expect([rollbacks, cards.length]).toEqual([on ? 1 : 0, 1]);
  if (on) return;
  expect(cards[0]).toContain('card only for scheduled-tools');
  // Another check failing with it still rolls back: the switch covers only this one.
  sha = A; path = `${w.cron}:${w.brew}`; tickRailWatch(deps);
  sha = 'c'.repeat(40); path = w.cron; version = false;
  expect(tickRailWatch(deps).status).toBe('rolled-back');
});
