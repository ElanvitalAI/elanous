export class BrowserActionError extends Error {
  constructor(
    readonly code: 'not-found' | 'no-page' | 'page-error' | 'refused' | 'eval-error' | 'bad-request' | 'timeout' | 'human-space' | 'handed-off' | 'takeover-required' | 'no-credential' | 'consent-denied' | 'consent-timeout',
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
