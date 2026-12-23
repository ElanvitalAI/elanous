// RELEASE-RETENTION: the 5-release ceiling, referenced-first, orphan grace, receipts, fail-closed.
import { expect, test } from 'bun:test';
import { planPartRetention, planReleaseRetention, retentionConfig, runRetention, type StoredObject } from './release-retention.js';

const cfg = retentionConfig();
const NOW = Date.parse('2026-12-19T00:00:00Z');
const old = '2026-11-01T00:00:00Z';
const fresh = '2026-12-18T00:00:00Z';
const rel = (v: string, updated = old): StoredObject[] => [`releases/${v}/a.zip`, `releases/${v}/a.zip.blockmap`].map((name) => ({ name, updated }));
const act = (p: { decisions: { name: string; action: string }[] }, v: string) => p.decisions.find((d) => d.name === `releases/${v}/a.zip`)?.action;

test('policy: ceiling 5, grace 7 days, receipts under the feed prefix', () => {
  expect(cfg.keepReleases).toBe(5);
  expect(cfg.orphanGraceMs).toBe(7 * 86_400_000);
  expect(cfg.receiptsPrefix).toBe('feed/retention-receipts/');
});

test('ceiling: 8 releases → newest 5 stay, older 3 are deleted once past grace; versions sort numerically (0.4.10 > 0.4.9)', () => {
  const vs = ['0.4.9', '0.4.10', '0.4.11', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16'];
  const plan = planReleaseRetention(vs.flatMap((v) => rel(v)), new Set(['0.4.16']), cfg, NOW);
  expect(vs.filter((v) => act(plan, v) === 'keep')).toEqual(['0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16']);
  expect(vs.filter((v) => act(plan, v) === 'delete')).toEqual(['0.4.9', '0.4.10', '0.4.11']);
});

test('a live-referenced old version is kept, and the total still never exceeds 5', () => {
  const vs = ['0.4.1', '0.4.12', '0.4.13', '0.4.14', '0.4.15', '0.4.16'];
  const plan = planReleaseRetention(vs.flatMap((v) => rel(v)), new Set(['0.4.16', '0.4.1']), cfg, NOW);
  expect(vs.filter((v) => act(plan, v) === 'keep')).toEqual(['0.4.1', '0.4.13', '0.4.14', '0.4.15', '0.4.16']);
  expect(act(plan, '0.4.12')).toBe('delete');
});

test('orphan inside the grace period waits; objects outside release folders are never touched', () => {
  const objs = [...rel('0.4.10', fresh), ...rel('0.4.11'), ...rel('0.4.12'), ...rel('0.4.13'), ...rel('0.4.14'), ...rel('0.4.15'), { name: 'releases/README.txt', updated: old }];
  const plan = planReleaseRetention(objs, new Set(['0.4.15']), cfg, NOW);
  expect(act(plan, '0.4.10')).toBe('grace');
  expect(plan.decisions.find((d) => d.name === 'releases/README.txt')?.action).toBe('keep');
});

test('fail-closed: no referenced versions / parts → refuse, nothing is deleted even with --apply', async () => {
  const plan = planReleaseRetention(['0.4.1', '0.4.2', '0.4.3', '0.4.4', '0.4.5', '0.4.6'].flatMap((v) => rel(v)), new Set(), cfg, NOW);
  expect(plan.refused).toBeTruthy();
  const removed: string[] = [];
  const r = await runRetention(plan, { remove: async (n) => { removed.push(n); }, writeReceipt: async () => undefined }, true, new Date(NOW), cfg.receiptsPrefix);
  expect(removed).toEqual([]);
  expect(r.refused).toBeTruthy();
  expect(planPartRetention([], new Set(), cfg, NOW, 'feed/doctor-remedy/', 'manifest.json').refused).toBeTruthy();
});

test('doctor-remedy parts: listed parts and manifest.json stay; unlisted parts wait out the grace then go; receipt written on apply only', async () => {
  const sha = (c: string) => c.repeat(64);
  const P = 'feed/doctor-remedy/';
  const objs: StoredObject[] = [
    { name: `${P}manifest.json`, updated: old }, { name: `${P}${sha('a')}-deps.tgz`, updated: old },
    { name: `${P}${sha('b')}-deps.tgz`, updated: old }, { name: `${P}${sha('c')}-deps.tgz`, updated: fresh },
  ];
  const plan = planPartRetention(objs, new Set([sha('a')]), cfg, NOW, P, 'manifest.json');
  expect(plan.decisions.map((d) => d.action)).toEqual(['keep', 'keep', 'delete', 'grace']);
  const removed: string[] = [];
  const receipts: Record<string, string> = {};
  const io = { remove: async (n: string) => { removed.push(n); }, writeReceipt: async (n: string, b: string) => { receipts[n] = b; } };
  const dry = await runRetention(plan, io, false, new Date(NOW), cfg.receiptsPrefix);
  expect([removed, Object.keys(receipts), dry.dry, dry.deleted]).toEqual([[], [], true, [`${P}${sha('b')}-deps.tgz`]]);
  const real = await runRetention(plan, io, true, new Date(NOW), cfg.receiptsPrefix);
  expect(removed).toEqual([`${P}${sha('b')}-deps.tgz`]);
  const [name, body] = Object.entries(receipts)[0]!;
  expect(name).toStartWith('feed/retention-receipts/doctor-remedy-2026-12-19');
  expect(JSON.parse(body)).toEqual(real);
  expect(real.grace).toEqual([`${P}${sha('c')}-deps.tgz`]);
});
