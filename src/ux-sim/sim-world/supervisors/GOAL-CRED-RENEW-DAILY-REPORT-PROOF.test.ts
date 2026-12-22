import { test } from 'bun:test';
import { tmpdir } from 'node:os';
import { cases, proveDailyReport } from './GOAL-CRED-RENEW-DAILY-REPORT-PROOF.js';

for (const scene of cases) test(`credential renewal daily report: ${scene}`, () => proveDailyReport(tmpdir(), scene));
