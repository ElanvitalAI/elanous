// The daemon and the web screens read the same values (graphs/policies/feature-viewer.yaml).
import policy from '../../graphs/policies/feature-viewer.yaml';
import { parse } from 'yaml';

// The web build hands the file over as text; Bun and the installed command hand over the parsed object.
const values = (typeof policy === 'string' ? parse(policy) : policy) as { fresh_ms: number; retry_ms: number; offline_member_ms: number; request_ms: number };
export const { fresh_ms: FEATURE_VIEWER_FRESH_MS, retry_ms: FEATURE_VIEWER_RETRY_MS, offline_member_ms: FEATURE_VIEWER_OFFLINE_MS, request_ms: FEATURE_VIEWER_REQUEST_MS } = values;
