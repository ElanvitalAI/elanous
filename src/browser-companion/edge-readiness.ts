import type { CompanionPolicy } from './protocol.js';

// Observe: authenticated handshake metadata. Judge: policy floor. Repair: explicit human card;
// this is guidance only, never a registry write, installation or profile/session migration.
export function companionReadiness(connection: { browser: string; browserVersion?: string } | null,
  policy: CompanionPolicy['edge']) {
  if (!connection) return { ready: false, code: 'extension-not-connected', card: {
    kind: 'extension-install', mode: policy.managedInstallAllowed ? 'policy-managed' : 'manual',
    message: 'Install the Elanous extension in your browser profile, then open its side panel and pair. If already installed, reconnect it.',
  } };
  if (connection.browser === 'Edge') {
    const version = connection.browserVersion ?? '';
    const major = /^\d+(?:\.\d+)*$/.test(version) ? Number(version.split('.')[0]) : NaN;
    if (!Number.isSafeInteger(major) || major < policy.minimumMajor) return {
      ready: false, code: Number.isSafeInteger(major) ? 'edge-version-too-old' : 'edge-version-unknown',
      reason: { kind: 'browser-version', minimumMajor: policy.minimumMajor,
        message: 'Update Edge and the Elanous extension, then reconnect before running the recipe.' },
    };
  }
  return { ready: true };
}
