/** What a computer signs so that one request can be told to come from it: this request, this moment, this body. */
export const DEVICE_ID = 'x-elanous-device';
export const DEVICE_AT = 'x-elanous-device-at';
export const DEVICE_SIGNATURE = 'x-elanous-device-signature';
/** The same words signed with the key of the recovery card; sent only by a computer that was given the card. */
export const RECOVERY_SIGNATURE = 'x-elanous-recovery-signature';
/** The same key, from the backup this computer made itself. A card holds that key too, so this says who asks and the card alone does not. */
export const OWN_BACKUP_SIGNATURE = 'x-elanous-own-backup-signature';
/** The app knows about approved computers; one that does not is told to update. */
export const KNOWS_DEVICES = 'x-elanous-knows-devices';

export function deviceRequestMessage(q: { deviceId: string; at: string; method: string; path: string; bodySha256: string }): Buffer {
  return Buffer.from(JSON.stringify(['elanous-device-request@1', q.deviceId, q.at, q.method, q.path, q.bodySha256]), 'utf8');
}
