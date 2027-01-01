// GUARDED-REPAIR (DIRECTOR 12-31 08:38). S: 249 repairs waited because their pull request touches a path that is kept for a reviewed body, and no
// server had a body that could take them; 130 of them touch the desktop app or remote control. Q: which may the fleet repair itself, and what keeps
// a person's reading of them? A: step one is this list: files of the desktop app and of remote control that draw a screen or decide what it shows.
// Everything that installs, updates, signs, starts a service or a program, reaches another computer or its keyboard, or knows sign-in, a secret,
// money, deletion or a permission stays as it was. Who may repair changes; who may land does not: HQ puts a mark on the repaired head, and
// no GREEN, review or ruling of an earlier head counts for it.
// Observation: a `guarded-repair-pushed` event with the files. Decision: the file list of the pull request at that moment. Recovery: a file outside
// the pull request, or a kept one, is refused at HQ before the push.
import { GUARDED_REPAIR_MARK } from '../receipt-identity/guarded-mark.js';

/** Only here may the fleet repair a guarded file. */
const SCREEN = /^(?:apps\/desktop\/src|src\/rtcu)\/.+\.(?:tsx?|jsx?|html|css)$/u;
/** Sign-in, keys, permissions and accounts. */
const SIGN_IN = /(?:^|[-_./])(?:auth|oauth|login|sign-?in|permissions?|consent|approv\w*|grant|gate|policy|preload|passkey|otp\w*|totp|password|credentials?|vault|secrets?|keys?|keychain|tokens?|accounts?|members?|enterprise|form|snippets|cookie|session-import|sign-up)/iu;
/** A word of the path that keeps the file, at the start of a name or of a part of it. */
const STAYS: readonly RegExp[] = [
  /(?:^|[-_./])(?:install|uninstall|updat|upgrade|download|release|first-?run|setup|onboard|startup|launch|notar|sign(?:ed|ing|-|\.)|post-update)/iu,
  /(?:^|[-_./])(?:service|daemon|supervis|recover|doctor|health|schtask|elevate|sandbox|runtime|container|wsl|keepalive|env)/iu,
  /(?:^|[-_./])(?:exec|spawn|process|child|worker|runner|run|job|deploy|guests?|hosts?|remote|cells?|cross-os|parallels|ssh|shell-|terminal|pwsh|bridge|tunnel|relay|probe|fanout|bundled)(?:[-_./]|$)/iu,
  /(?:^|[-_./])(?:hands?|inputs?|computer|press|act|native|draw-in-app|recipe|skydive-(?:lane|trial)|try-three|office-three|windows-screen|branches-closed|screen-entry|output-first|reversible|screen-ar|mac-to|open-there|weave-run)(?:[-_./]|$)/iu,
  SIGN_IN,
  /(?:^|[-_./])(?:credits?|redeem|billing|budget|cost|payment|wallet|spend|compute-grant|code-benefits)/iu,
  /(?:^|[-_./])(?:delete|purge|cleanup|wipe|retention|destroy|reset|leftovers|trash|extensions?)/iu,
  /^apps\/desktop\/src\/(?:main|menu-words|quiet-work|work-pane-model|crash-notes|cell-host)\.ts$/u,
  // These start programs on the computer they run on (guarded-repair.test.ts looks for others).
  /^apps\/desktop\/src\/(?:browser-pane|browser-toolbar-width-harness|browser-world-drawer(?:-fleet)?|working-place|design\/export-png|features\/browser\/index|features\/notices\/system-says)\.ts$/u,
  /^src\/rtcu\/multi-os\/one-file-handover\.ts$/u,
];
export const namesKept = (file: string): boolean => STAYS.some(x => x.test(file));
/** A name for sign-in, keys, permissions or accounts: a test that carries it stays guarded whatever it loads. */
export const namesSignIn = (file: string): boolean => SIGN_IN.test(file);
/** A guarded file that step one leaves to the fleet. */
export const freeScreenFile = (file: string): boolean => SCREEN.test(file) && !namesKept(file);

/** The mark HQ puts on a head whose repair touched a guarded pull request. */
export const markMessage = (pr: number): string => `Repaired by the fleet: a new check, a new review and a new reading of #${pr}\n\n${GUARDED_REPAIR_MARK.trailer}: ${GUARDED_REPAIR_MARK.value}\n`;
