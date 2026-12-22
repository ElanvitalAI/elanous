import policy from '../../graphs/policies/credential-renewal.yaml';
import { debug } from '../debug/log.js';
import { bindRecipeBridge } from '../tool-runtime/desktop-browser-runtimes.js';

/** Policy order is authoritative; discovery supplies availability and the authenticated endpoint. */
export function selectRenewalBody(raw: unknown = policy) {
  const drivers = (raw as { browser?: { drivers?: unknown } } | null)?.browser?.drivers;
  if (!Array.isArray(drivers) || !drivers.length || drivers.some(d =>
    !d || typeof d.id !== 'string' || !d.id.trim() || typeof d.instance !== 'string' ||
    !/^browser-bridge(?:-[a-zA-Z0-9_.-]+)?\.json$/.test(d.instance)) ||
    new Set(drivers.map(d => d.id)).size !== drivers.length ||
    new Set(drivers.map(d => d.instance)).size !== drivers.length) {
    throw new Error('Invalid credential renewal browser.drivers policy');
  }
  for (const { id: driver, instance } of drivers as { id: string; instance: string }[]) {
    let call: ReturnType<typeof bindRecipeBridge>;
    try { call = bindRecipeBridge(instance); } catch { continue; }
    debug.log('credential.renewal', 'body.selected', { driver, instance });
    return { driver, instance, call };
  }
  debug.log('credential.renewal', 'body.unavailable', { drivers: drivers.map(d => d.id) });
  throw new Error('No policy-listed renewal browser is available');
}
