import { proveDailyReport } from '../supervisors/GOAL-CRED-RENEW-DAILY-REPORT-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CRED-RENEW-RESULT-IS-DONE',
  title: 'Renewal status reference time and invalid receipt dates',
  async run(ctx) {
    try {
      await proveDailyReport(ctx.universeRoot, 'text');
      await proveDailyReport(ctx.universeRoot, 'nonexistent-date');
      ctx.recorder.event('renewal-report', { text: 'verified', invalidDate: 'rejected' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('renewal report regression', String(error));
    }
  },
}];
