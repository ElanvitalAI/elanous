// Surface-unification ROADMAP §F1 (2026-05-11) — every starter
// template under samples/workflows/templates/ must parse cleanly so
// PWA's "+ New" picker (F2) can copy them into the user's project
// without surprise validation failures.

import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { parseWorkflowYaml } from '../src/workflow-runtime/parser';
import { listTemplateCatalog } from '../src/nexus/api/workflow-templates';

const TEMPLATES_DIR = join(import.meta.dir, '..', 'samples', 'workflows', 'templates');

describe('starter templates parse', () => {
  const files = readdirSync(TEMPLATES_DIR).filter((f) => f.endsWith('.yaml'));

  it('contains 9 starter templates (F1 spec)', () => {
    // The original F1 set plus #65498; newer templates remain in the full catalog.
    const originalNames = new Set([
      'approval-gated-deploy.yaml', 'chat-driven-research.yaml', 'check-before-sending.yaml',
      'discord-listen-and-respond.yaml', 'find-the-cause.yaml', 'http-poll-then-alert.yaml',
      'manual-quickstart.yaml', 'scheduled-daily-digest.yaml', 'webhook-deploy-hook.yaml',
    ]);
    const files = readdirSync(TEMPLATES_DIR).filter((f) => originalNames.has(f));
    expect(files.length).toBe(9);
  });

  it('includes the decision template and existing starter templates', () => {
    // 출처: #64314 adds decide-from-two-sides.yaml to the eight F1 starter templates.
    expect(files.length).toBeGreaterThanOrEqual(9);
    expect(files).toContain('decide-from-two-sides.yaml');
  });

  it('exposes both the cause and decision workflows through the catalog and parser', () => {
    const catalog = listTemplateCatalog();
    for (const id of ['find-the-cause', 'decide-from-two-sides']) {
      const entry = catalog.find((item) => item.id === id);
      expect(entry).toBeDefined();
      expect(parseWorkflowYaml(entry!.yaml).ok).toBe(true);
    }
  });

  for (const f of files) {
    it(`parses ${f} without issues`, () => {
      const yaml = readFileSync(join(TEMPLATES_DIR, f), 'utf-8');
      const result = parseWorkflowYaml(yaml);
      if (!result.ok) {
        // Surface the issues so test output is debuggable.
        // eslint-disable-next-line no-console
        console.error(`Validation issues for ${f}:`, result.issues);
      }
      expect(result.ok).toBe(true);
    });
  }

  it('every template carries _meta.template metadata for the picker', () => {
    for (const f of files) {
      const yaml = readFileSync(join(TEMPLATES_DIR, f), 'utf-8');
      // _meta is stripped by the schema validator (workflows define the
      // executable fields only). Source-level grep is the simplest gate.
      expect(yaml).toContain('_meta:');
      expect(yaml).toContain('template:');
    }
  });
});
