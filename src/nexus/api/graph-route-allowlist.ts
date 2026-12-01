/**
 * TRIGGER-WEBHOOK-ONE-DOOR: graph webhooks no longer mount on workflow-runtime `/v1/workflows/webhooks/*`;
 * they enter exclusively through els HOOK-IN (`POST /els/v1/hook/<name>`).
 * This allowlist therefore always fails closed (`false`).
 */
export function isSelfVerifiedGraphWebhookRequest(_method: string, _pathname: string, _daemon?: {
  isSelfVerifiedGraphWebhookRoute?: (method: string, path: string) => boolean;
}): boolean {
  return false;
}
