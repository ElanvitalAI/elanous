// STUDIO-ALL-FREE-UNTIL-OPENED — one value says whether anything asks for a plan (graphs/policies/studio-access.yaml).
import policy from '../../graphs/policies/studio-access.yaml';

/** Are paid plans open? Only the literal `true` opens them. */
export const paidPlansOpen = (value: unknown = policy?.paid_access_enabled): boolean => value === true;
