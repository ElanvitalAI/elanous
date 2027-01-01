// The public relay has no credential for our usage service.
export const RELAY_USAGE_CREDENTIAL = /^eru_[A-Za-z0-9_-]{32,128}$/;

export function readRelayUsageCredential(path: string | undefined): undefined {
  if (path) console.error('Relay usage reporting is not in the public copy: this relay starts without it.');
  return undefined;
}
