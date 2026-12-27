import { expect, test } from 'bun:test';
import { mergeRegistry } from './registry-merge.js';

// The branch commit is unavailable on this server; the text is from the mission.
const branch = `{
  "schema": 1,
  "entries": {
    "supervisors/CORE-FINDINGS-RESOURCE-LEDGER-REST-C2": {
      "expect": "green",
      "greenSince": "2026-12-26 CORE-FINDINGS-RESOURCE-LEDGER-REST-C2",
      "reason": "Registered off actors retain their fields through reactivation during and after compaction."
    }
  }
}\n`;
const main = `{
  "schema": 1,
  "entries": {
    "supervisors/CORE-FINDINGS-RESOURCE-LEDGER-REST-C2": {
      "expect": "green",
      "greenSince": "2026-12-26",
      "reason": "Registered off temporary actors retain owner and registration fields through actual compaction, a single status-only patch, and foldWorld.",
      "redReason": ""
    }
  }
}\n`;

test('58074 record merges against an empty base', () => {
  const result = mergeRegistry('src/ux-sim/worlds/expect/supervisors/core-findings-resource-ledger-rest-c2.json', '{"schema":1,"entries":{}}', branch, main);
  expect(result.ok).toBe(true);
  if (result.ok) expect(JSON.parse(result.text)).toEqual(JSON.parse(main));
});
