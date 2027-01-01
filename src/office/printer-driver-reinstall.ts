/** Seed step for OFFICE-HELPDESK-SELF-HEAL-RECIPE. No shell text or paths cross this boundary.
 * WIN-PS-FANOUT-SUBCAPTAIN supplies the trusted host: org-scoped handle resolution, bounded
 * execution, per-PC serialization, HTTPS/Kerberos/JEA and atomic stop/supervisor checks.
 * pnputil reinstalls only the bound printer package (never wildcard deletion); snapshot/restore
 * must preserve the previous package, printer binding and spooler state before any mutation.
 */
export interface PrinterState { packagePresent: boolean; driverReady: boolean; spoolerRunning: boolean }
export type PrinterAction = 'fetch-package' | 'reinstall' | 'restart-spooler' | 'rollback';
export interface PrinterRepairPort {
  inspect(handle: string): Promise<PrinterState>;
  /** Must include authorization, stop latch and UAC/secure-desktop detection on every call. */
  verdict(handle: string, action: PrinterAction): Promise<'allow' | 'needs-human' | 'stopped'>;
  fetchOrgPackage(handle: string): Promise<boolean>;
  snapshot(handle: string): Promise<string>;
  pnputil(handle: string, operation: 'reinstall' | 'restore', snapshot: string): Promise<boolean>;
  restartSpooler(handle: string): Promise<boolean>;
  /** Restores spooler state as well as checking the old package/binding. */
  verifyRollback(handle: string, snapshot: string): Promise<boolean>;
}
const checkedState = (s: PrinterState): PrinterState => ({ packagePresent: s.packagePresent, driverReady: s.driverReady, spoolerRunning: s.spoolerRunning });
export interface PrinterCheck { phase: 'pre' | 'post'; state: PrinterState }
export interface PrinterReceipt {
  outcome: 'done' | 'needs-human';
  step: 'printer-driver-reinstall';
  checks: PrinterCheck[];
  rollback: 'not-needed' | 'verified' | 'failed' | 'held';
  card?: { reason: string; next: 'review-printer-repair' };
}
const active = new WeakSet<PrinterRepairPort>();
export async function reinstallPrinterDriver(handle: unknown, port?: PrinterRepairPort): Promise<PrinterReceipt> {
  const receipt: PrinterReceipt = { outcome: 'needs-human', step: 'printer-driver-reinstall', checks: [], rollback: 'not-needed' };
  const card = (reason: string) => { receipt.card = { reason, next: 'review-printer-repair' }; return receipt; };
  // Opaque references only: no UNC paths, credentials, commands or customer strings in receipts.
  if (typeof handle !== 'string' || !/^[\w:-]{1,120}$/.test(handle)) return card('invalid-handle');
  if (!port) return card('needs-WIN-PS-FANOUT-SUBCAPTAIN');
  if (active.has(port)) return card('repair-in-progress');
  active.add(port);
  let snapshot: string | undefined;
  let mutated = false;
  let failure = 'host-failed';
  const allowed = async (action: PrinterAction) => {
    const verdict = await port.verdict(handle, action);
    if (verdict !== 'allow') { failure = verdict; return false; }
    return true;
  };
  try {
    const pre = await port.inspect(handle);
    receipt.checks.push({ phase: 'pre', state: checkedState(pre) });
    snapshot = await port.snapshot(handle);
    if (!snapshot) return card('snapshot-missing');
    if (!pre.packagePresent) {
      if (!await allowed('fetch-package')) return card(failure);
      mutated = true; // Fetch may change the store even when it fails or throws.
      failure = 'package-missing';
      if (!await port.fetchOrgPackage(handle) || !(await port.inspect(handle)).packagePresent) throw new Error('fetch failed');
    }
    if (!await allowed('reinstall')) {
      if (mutated) throw new Error('reinstall held');
      return card(failure);
    }
    mutated = true; // A throw or false can still mean a partially changed driver store.
    failure = 'reinstall-failed';
    if (await port.pnputil(handle, 'reinstall', snapshot)) {
      failure = 'spooler-restart-failed';
      if (await allowed('restart-spooler') && await port.restartSpooler(handle)) {
        const post = await port.inspect(handle);
        receipt.checks.push({ phase: 'post', state: checkedState(post) });
        if (post.packagePresent && post.driverReady && post.spoolerRunning) {
          receipt.outcome = 'done';
          return receipt;
        }
        failure = 'post-check-failed';
      }
    }
  } catch { /* Never return raw host output, exception text, package paths or credentials. */ }
  finally { if (!mutated || receipt.outcome === 'done') active.delete(port); }
  try {
    if (mutated && snapshot) {
      // Stop/secure desktop also gates recovery: hand over instead of bypassing the latch.
      if (await port.verdict(handle, 'rollback') !== 'allow') receipt.rollback = 'held';
      else receipt.rollback = await port.pnputil(handle, 'restore', snapshot)
        && await port.verifyRollback(handle, snapshot) ? 'verified' : 'failed';
    }
  } catch { receipt.rollback = 'failed'; }
  finally { active.delete(port); }
  return card(failure);
}
