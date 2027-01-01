export class BrowserActionError extends Error {
  readonly audit?: Record<string, unknown>;
  constructor(
    readonly code: 'not-found' | 'no-page' | 'page-error' | 'refused' | 'eval-error' | 'bad-request' | 'timeout' | 'human-space' | 'handed-off' | 'takeover-required' | 'no-credential' | 'consent-denied' | 'consent-timeout' | 'not-filled',
    message: string,
    auditOrOptions?: Record<string, unknown> | ErrorOptions,
    options?: ErrorOptions,
  ) {
    const isErrorOptions = auditOrOptions !== undefined && !options && Object.keys(auditOrOptions).length === 1 && 'cause' in auditOrOptions;
    super(message, isErrorOptions ? (auditOrOptions as ErrorOptions) : options);
    this.audit = isErrorOptions ? undefined : (auditOrOptions as Record<string, unknown> | undefined);
  }
}
