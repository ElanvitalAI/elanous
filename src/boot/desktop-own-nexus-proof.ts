import { createHmac } from 'node:crypto';

export const DESKTOP_OWN_NEXUS_PATH = '/v1/desktop/own-nexus';
const PURPOSE = 'elanous desktop own nexus v1';

export function desktopOwnNexusAnswer(token: string, host: string, question: string): string {
  return createHmac('sha256', token).update(`${PURPOSE}\n${host}\n${question}`).digest('hex');
}
