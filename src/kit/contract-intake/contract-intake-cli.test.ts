// GOAL-CONTRACT-AT-REGISTRATION (r1c m2) — the REAL CLI action (`eln release checklist contract-intake`) in an isolated --config-dir:
// dry-run writes the BRD queue file · `--json --apply --max 1` applies one (before row → after row) and reports the capped one ·
// a set refusal (a live-universe doneProof · principles-lint live-wait-done) is in the JSON `failed` AND the process exit code is 1.
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import * as store from '../../release-loop/feature-store.js';
import { simCli } from '../../ux-sim/in-process-cli.js';

const V = '9.18.0';

// the process boundary is the point (the exit code) — the single test CLI door in spawn mode
async function cli(dir: string, args: string[]): Promise<{ code: number; json: any }> {
  const r = await simCli(['--config-dir', dir, 'release', 'checklist', 'contract-intake', '--version', V, '--json', ...args], { mode: 'spawn', allowPaths: [['release', 'checklist', 'contract-intake']] });
  const line = r.stdout.trim().split('\n').reverse().find(l => l.startsWith('{')) ?? 'null';
  return { code: r.exitCode, json: JSON.parse(line) };
}

test('contract-intake CLI: dry-run queue file · --apply --max 1 (before → after · capped) · a refused set → JSON failed ⊕ exit 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gcr-cli-'));
  const old = getElanousConfigDirOverride();
  try {
    setElanousConfigDir(dir, 'programmatic');
    store.mutate(V, store.releasedVersion(), `${V}-dev.0`, data => {
      const at = '2026-12-17T06:00:00.000Z';
      for (const id of ['CLI-A', 'CLI-B']) data.items.push({ id, title: `칸 ${id} — 대상 경로: src/kit/y/index.ts`, status: 'yellow', priority: 'P0', doneCriterion: '완료', updatedAt: at, updatedBy: 'sim' } as never);
      data.items.push({ id: 'CLI-LIVE', title: '칸 CLI-LIVE — 대상 경로: src/kit/y/index.ts', status: 'yellow', priority: 'P0', doneCriterion: '운영에서 관측', doneProof: { universe: 'live', command: 'eln ops status' }, updatedAt: at, updatedBy: 'sim' } as never);
      return true;
    });
  } finally { resetElanousConfigDir(); if (old) setElanousConfigDir(old, 'programmatic'); }
  try {
    const dry = await cli(dir, []);
    expect([dry.code, dry.json.drafted, dry.json.applied]).toEqual([0, 3, []]);
    expect(existsSync(join(dir, 'loop-agents', 'brd', 'needs-contract.json'))).toBe(true);

    const one = await cli(dir, ['--apply', '--max', '1', '--cell', 'CLI-A', 'CLI-B']);
    expect([one.code, one.json.applied, one.json.capped, one.json.failed]).toEqual([0, ['CLI-A'], 1, {}]);
    const rows = readFileSync(join(dir, 'loop-agents', 'brd', 'contract-intake.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(rows.map(r => `${r.cell} ${r.phase}`)).toEqual(['CLI-A before', 'CLI-A after']);

    const refused = await cli(dir, ['--apply', '--cell', 'CLI-LIVE']);
    expect(refused.code).toBe(1);
    expect(Object.keys(refused.json.failed)).toEqual(['CLI-LIVE']);
    expect(refused.json.exitCode).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000); // source: #47130 — 3 sequential mode: 'spawn' CLI calls (~3.6s+ startup each) exceed Bun's 5000ms default test timeout
