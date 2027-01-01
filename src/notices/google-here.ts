// ANDROID-NOTICES — a headquarters tells its own Android phones itself, as it does its iPhones (apple-here.ts): the same list of phones, the
// same few kinds. There is no key file: the account of the operation is signed in on this computer already, and gives a pass for an hour.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { calls, headquarters, known } from './apple-here.js';
import type { AppleAnswer } from './apple-sender.js';
import { googleSender, type GoogleSender } from './google-sender.js';
import { noticePushPolicy } from './notice-push-policy.js';

let trial: GoogleSender | undefined;
export function _setGoogleHereForTest(sender: GoogleSender | undefined): void { trial = sender; }

const passOf = (folder: string) => async (): Promise<string | null> => {
  try {
    const { stdout } = await promisify(execFile)('gcloud', ['auth', 'print-access-token', '--quiet'], { timeout: noticePushPolicy.google.sign_in_ms, env: { ...process.env, CLOUDSDK_CONFIG: folder, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' } });
    return stdout.trim() || null;
  } catch { return null; } // the words of the program may hold an address or an account; the sender logs that there was no pass
};

let kept: { mark: string; send: GoogleSender } | undefined;
function sender(): GoogleSender | null {
  const gate = headquarters()?.google_notices;
  if (!gate) return null;
  if (trial) return trial;
  const mark = `${gate.project}\n${gate.sign_in}`;
  if (kept?.mark !== mark) kept = { mark, send: googleSender({ project: gate.project, pass: passOf(gate.sign_in) }) };
  return kept.send;
}

/** Can this computer tell the Android phone that asks? */
export const googleHere = (device: string | undefined): boolean => known(device) && !!sender();

/** `quiet`: not a thing for this phone, or the gate no longer names a project. Nothing was sent. */
export async function sendGoogleHere(phone: { readonly token: string; readonly device: string }, block: string, kind: string | undefined, same?: string): Promise<AppleAnswer | 'quiet'> {
  const send = sender();
  if (!send || !headquarters()?.phone_notices) return 'quiet';
  if (!known(phone.device)) return 'gone';
  return calls(kind) ? send(phone.token, block, same) : 'quiet';
}
