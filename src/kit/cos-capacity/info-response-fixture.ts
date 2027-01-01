import type { IncidentNotice } from '../incident/index.js';

/** The information-only incident used by the response-deadline regression test. */
export const infoResponseNotice: IncidentNotice = {
  kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-info', body: 'Information',
  dedupeKey: 'unmapped-info', mailKind: 'event', actionRequired: false,
  threadRef: 'incident:unmapped-info',
};
