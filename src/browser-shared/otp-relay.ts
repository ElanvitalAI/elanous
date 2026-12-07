export const OTP_RELAY_PATH = '/v1/relay/browser-otp';
export type RelayOtpSource = 'ios-shortcut' | 'android' | 'mail';

export interface RelayOtpEvent {
  source: RelayOtpSource;
  text: string;
  /** Site configured by the sender for messages without a WebOTP line. */
  site?: string;
}

export interface ReceivedRelayOtpEvent extends RelayOtpEvent {
  receivedAt: number;
}

export function parseRelayOtpEvent(value: unknown): RelayOtpEvent | null {
  if (!value || typeof value !== 'object') return null;
  const { source, text, site } = value as Partial<RelayOtpEvent>;
  if (source !== 'ios-shortcut' && source !== 'android' && source !== 'mail') return null;
  if (typeof text !== 'string' || !text.trim()) return null;
  if (site !== undefined && (typeof site !== 'string' || !/^([a-z\d-]+\.)+[a-z\d-]+$/i.test(site))) return null;
  return { source, text, ...(site === undefined ? {} : { site: site.toLowerCase() }) };
}
