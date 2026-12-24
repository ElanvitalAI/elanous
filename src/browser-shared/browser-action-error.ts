export class BrowserActionError extends Error {
  constructor(readonly code: 'not-found' | 'refused' | 'eval-error' | 'bad-request' | 'timeout' | 'human-space' | 'handed-off' | 'takeover-required' | 'no-credential' | 'consent-denied' | 'consent-timeout', message: string) {
    super(message);
  }
}
