import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isRepairLaneCell, parseClaimFreeze } from './claim-freeze.js';

const shipped = parseClaimFreeze(parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/work-pull.yaml'), 'utf8')));

describe('WORK-CLAIM-FREEZE-UNTIL-PR-CLEAN', () => {
  test('shipped policy: off · LAND-REPAIR lane · drafts adoptable', () => {
    expect(shipped.enabled).toBe(false);
    expect(shipped.adoptDraftPrs).toBe(true);
    expect(isRepairLaneCell('LAND-REPAIR-48098', shipped)).toBe(true);
    expect(isRepairLaneCell('COS-MAIL-1', shipped)).toBe(false);
  });
  test('unreadable / partial block = off with defaults', () => {
    expect(parseClaimFreeze(null).enabled).toBe(false);
    expect(parseClaimFreeze({ new_claim_freeze: { enabled: true, adopt_draft_prs: false } })).toEqual({ enabled: true, repairLanes: ['LAND-REPAIR-*'], adoptDraftPrs: false });
  });
});
