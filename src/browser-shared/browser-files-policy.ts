import { parse } from 'yaml';
import pack from '../../graphs/policies/browser-files.yaml';
const data = (typeof pack === 'string' ? parse(pack) : pack) as Record<string, unknown>;
function positive(key: string): number {
  const value = data[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw Error(`browser files policy: invalid ${key}`);
  return value;
}
export const browserFilesPolicy = {
  maxBytes: positive('max_bytes'), transferTimeoutMs: positive('transfer_timeout_ms'), approvalTimeoutMs: positive('approval_timeout_ms'),
  authorityTimeoutMs: positive('authority_timeout_ms'), chooserTimeoutMs: positive('chooser_timeout_ms'),
};
