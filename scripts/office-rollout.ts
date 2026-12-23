import { runOfficeRollout } from '../src/platform/office-rollout.js';
if (import.meta.main) {
  try {
    if (process.argv.slice(2).some(arg => arg !== '--retry')) throw new Error();
    const receipt = await runOfficeRollout({ retry: process.argv.includes('--retry') });
    // Customer inventory stays in the user-scope receipt, never stdout/logs.
    console.log(JSON.stringify({ total: receipt.rows.length, verified: receipt.rows.filter(r => r.status === 'verified').length }));
    process.exitCode = receipt.rows.every(r => r.status === 'verified') ? 0 : 1;
  } catch { console.error('Rollout unavailable. Check the user-scope plan, receipt and active lock.'); process.exitCode = 1; }
}
