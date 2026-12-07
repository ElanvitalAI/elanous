import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const policy = () => parse(readFileSync(new URL('./hematopoiesis.yaml', import.meta.url), 'utf8'));

describe('hematopoiesis policy', () => {
  test('declares bounded, isolated lineages and demand clamps', () => {
    const p = policy();
    expect(p.pool.hosts).toEqual(['fleet', 'spot']);
    expect(p.pool.refuse_hosts).toContain('hq');
    expect(p.pool.max_jobs_per_cell).toBe(1);
    expect(p.pool.reset_on_release).toEqual(['clean_worktree', 'revoke_temporary_credentials', 'record_state']);
    expect(p.pool.reset_failure).toBe('terminate');
    expect(p.stem.min).toBeGreaterThan(0);
    expect(p.stem.max).toBeGreaterThanOrEqual(p.stem.min);
    expect(p.stem.excludes).toEqual(['pwa', 'desktop', 'chrome', 'sim_world']);
    expect(Object.keys(p.progenitors).sort()).toEqual(['browser', 'pwa-build', 'sim']);
    for (const lineage of Object.values(p.progenitors) as any[]) {
      expect(lineage.parent).toBe('stem');
      expect(lineage.min).toBe(0);
      expect(lineage.max).toBeGreaterThan(0);
    }
    expect(p.cytokines.formula).toBe('clamp_weighted_sum');
    expect(p.cytokines.upper_bounds).toEqual(['lineage_max', 'monthly_budget', 'host_room']);
    expect(p.cytokines.signals.stem).toEqual({ needs_merge: 1, stale_touch_over_threshold: 0.5, review_must_fix: 0.5, cell_decomposition: 0.2 });
    expect(p.cytokines.idle_zero_minutes).toBe(30);
    expect(p.cytokines.writer).toBe('GUARDIAN');
    expect(p.cytokines.signals['pwa-build']).toEqual({ pwa_build_requests: 1 });
    expect(p.cytokines.signals.browser).toEqual({ browser_requests: 1 });
    expect(p.cytokines.signals.sim).toEqual({ sim_requests: 1 });
  });
  test('declares four stem recipes with complete contracts', () => {
    const recipes = policy().recipes;
    expect(recipes.map((r: any) => r.id)).toEqual(['smart-merge', 'stale-keeper', 'review-fix', 'reroll']);
    for (const r of recipes) {
      expect(r.lineage).toBe('stem');
      for (const field of ['needs', 'tools', 'rights']) expect(r[field].length).toBeGreaterThan(0);
      for (const field of ['brain', 'supervisor', 'output']) expect(r[field]).toBeTruthy();
      expect(r.input_schema.required.length).toBeGreaterThan(0);
      expect(r.max_wall_min).toBeGreaterThan(0);
    }
    expect(recipes[0].push_to_pr).toBe(false);
    expect(recipes[1].push_to_pr).toBe(false);
  });
});
