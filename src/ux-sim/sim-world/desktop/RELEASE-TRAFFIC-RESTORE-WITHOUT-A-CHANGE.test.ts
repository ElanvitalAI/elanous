import { test } from 'bun:test';
import { simWorldScenarios } from './RELEASE-TRAFFIC-RESTORE-WITHOUT-A-CHANGE.js';
test('release traffic restore scene', async () => { await simWorldScenarios[0]!.run({} as never); }, 30000);
