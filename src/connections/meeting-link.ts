/** The address of a video meeting in the fields of a calendar entry. Only a known service is one, and the address is all that leaves the calendar: the text around it stays there. */

/** Known video-meeting service hosts allowed as a one-press «Join» destination. */
export const KNOWN_MEETING_HOSTS: readonly string[] = [
  'zoom.us', 'zoomgov.com', 'meet.google.com', 'teams.microsoft.com', 'teams.live.com', 'webex.com', 'whereby.com', 'meet.jit.si', 'gather.town', 'around.co',
];

export function allowlistedMeetingUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim()), host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' || !KNOWN_MEETING_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return null;
    parsed.username = ''; parsed.password = '';
    return parsed.href;
  } catch { return null; }
}

/** The first one, in the order of the fields. */
export function meetingLinkIn(fields: readonly (string | undefined)[]): string | null {
  for (const field of fields) for (const found of field?.match(/https:\/\/[^\s<>"')\]}]+/giu) ?? []) {
    const link = allowlistedMeetingUrl(found.replace(/[.,;:!?]+$/u, ''));
    if (link) return link;
  }
  return null;
}
