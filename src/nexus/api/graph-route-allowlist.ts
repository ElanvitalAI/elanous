/**
 * TRIGGER-WEBHOOK-ONE-DOOR: a caller from outside enters only through els HOOK-IN (`POST /els/v1/hook/<name>`).
 * Graph webhooks also mount on `/v1/workflows/webhooks/*`, but there the owner's key comes first:
 * a graph webhook's own auth never replaces it, so this always answers `false`.
 */
export function isSelfVerifiedGraphWebhookRequest(_method: string, _pathname: string, _daemon?: {
  isSelfVerifiedGraphWebhookRoute?: (method: string, path: string) => boolean;
}): boolean {
  return false;
}
