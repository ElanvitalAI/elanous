import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SUPERVISOR_TEMPLATE_CAP,
  UiTemplateRevisionStore,
} from './ui-template-supervisor-edit.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const V1_YAML = `component: price-tile@1
props:
  symbol: { type: string, required: true }
body:
  - box:
      chrome: { title: "{symbol}" }
      children:
        - text: { bind: "ind:quote/{symbol}/last" }
`;

const V2_VALID_YAML = `component: price-tile@1
props:
  symbol: { type: string, required: true }
body:
  - box:
      chrome: { title: "{symbol} Live" }
      children:
        - text: { bind: "ind:quote/{symbol}/last" }
        - badge: { bind: "ind:quote/{symbol}/chg_pct" }
`;

const BAD_PRIMITIVE_YAML = `component: price-tile@1
body:
  - arbitrary-script-widget: { bind: "http:evil/leak" }
`;

describe('ELS-UI-TEMPLATE-SUPERVISOR-EDIT cap:L3 template edit, validation, rollback, and ledger', () => {
  test('publishes valid supervisor diff as new @2 revision with 3-size sim snapshots, refuses invalid diff, and rolls back to @1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-tpl-sup-edit-'));
    temps.push(dir);
    const store = new UiTemplateRevisionStore(dir);
    store.seedInitial('price-tile', V1_YAML, 'system', '2026-12-01T00:00:00Z');

    // 1. Valid cap:L3 supervisor edit -> @2 + 3-size snapshots
    const pub = store.applySupervisorEdit({
      supervisorId: 'ux-super-agent',
      capability: SUPERVISOR_TEMPLATE_CAP,
      templateId: 'price-tile',
      proposedYaml: V2_VALID_YAML,
      reason: 'add change-pct badge',
      at: '2026-12-01T00:01:00Z',
    });
    expect(pub.ok).toBe(true);
    if (pub.ok) {
      expect(pub.activeRev).toBe(2);
      expect(pub.versionedId).toBe('price-tile@2');
      expect(pub.snapshots.length).toBe(3);
      for (const snap of pub.snapshots) {
        expect(snap.lines.length).toBe(snap.h);
        expect(snap.lines.every((l) => l.length === snap.w)).toBe(true);
        expect(snap.lines.join('\n')).toContain('price-tile@2');
      }
    }

    // 2. Invalid diff (unknown primitive + disallowed bind scheme) -> refused, active stays @2
    const bad = store.applySupervisorEdit({
      supervisorId: 'ux-super-agent',
      capability: SUPERVISOR_TEMPLATE_CAP,
      templateId: 'price-tile',
      proposedYaml: BAD_PRIMITIVE_YAML,
      reason: 'bad edit',
      at: '2026-12-01T00:02:00Z',
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.code).toBe('validation-failed');
      expect(bad.activeRev).toBe(2);
    }
    expect(store.getActiveRevision('price-tile')?.rev).toBe(2);

    // 3. Insufficient capability -> refused
    const lowCap = store.applySupervisorEdit({
      supervisorId: 'hand-1',
      capability: 'cap:L1',
      templateId: 'price-tile',
      proposedYaml: V2_VALID_YAML,
      reason: 'unauthorized edit',
      at: '2026-12-01T00:02:30Z',
    });
    expect(lowCap.ok).toBe(false);
    if (!lowCap.ok) expect(lowCap.code).toBe('cap-refused');

    // 4. Rollback to @1 -> exact original YAML restored
    const rb = store.rollbackToRevision({
      supervisorId: 'ux-super-agent',
      templateId: 'price-tile',
      targetRev: 1,
      reason: 'revert badge layout',
      at: '2026-12-01T00:03:00Z',
    });
    expect(rb.ok).toBe(true);
    if (rb.ok) {
      expect(rb.activeRev).toBe(1);
      expect(rb.yaml).toBe(V1_YAML);
      expect(rb.snapshots.length).toBe(3);
    }
    expect(store.getActiveRevision('price-tile')?.yaml).toBe(V1_YAML);

    // 5. Ledger records every action (seed, publish, refused x2, rollback)
    const ledger = store.readLedger();
    expect(ledger.map((e) => e.action)).toEqual(['seed', 'publish', 'refused', 'refused', 'rollback']);
    expect(ledger[4]!.fromRev).toBe(2);
    expect(ledger[4]!.toRev).toBe(1);
  });
});
