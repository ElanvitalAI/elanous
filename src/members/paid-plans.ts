// STUDIO-ALL-FREE-UNTIL-OPENED — one value says whether anything asks for a plan (graphs/policies/studio-access.yaml).
import policy from '../../graphs/policies/studio-access.yaml';
import { parse } from 'yaml';

/** Are paid plans open? Only the literal `true` opens them. */
const bundled = typeof policy === 'string' ? (() => { try { return parse(policy); } catch { return {}; } })() : policy;
export const paidPlansOpen = (value: unknown = bundled?.paid_access_enabled): boolean => value === true;
