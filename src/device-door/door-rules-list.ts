// One line for each rule of the door, right under its own name: `export { pause } from './pause.js';` with `pause: MakeDoorRule` (door-rules.ts).
// The names stand here before the rules do, so that many can be written at the same time and two of them never change the same lines.
export { invite } from './invite-rule.js';
export { expectedWords } from './words-to-expect.js';
export { greet } from './greet-rule.js';
export { sayToAll } from './say-to-all.js'; // ALL-SCREENS-SAY-ONE-THING
// DOOR-LETS-NOBODY-NEW-IN-WITH-GUESTS
// GUEST-COUNT-ON-THE-WALL
export { houseCount } from "./house-count.js";
// GUEST-DAY-PAUSE-ALL-SCREENS
export { pause } from './pause.js';
export { ink } from './ink.js';
// GUEST-WISH-CAN-BE-TAKEN-BACK
// HOST-CHOOSES-WHAT-A-SCREEN-SHOWS
// HOST-QUESTION-REMINDS-THEN-SECOND-PERSON
export { hostQuestionRemind } from './host-question-remind.js';
// HOST-TAKES-A-RESULT-DOWN
// HOST-TOLD-WHEN-A-SCREEN-IS-LOST
// HUE-MOTION-WAKES-THE-SCREEN
// PAD-EXAMPLES-TO-TAP
// PAD-TELLS-ITS-CHARGE-AND-LOCK
export { condition } from './condition-rule.js';
// RESULT-GOES-TO-THE-SCREEN-NAMED
export { bring } from './bring-to-screen.js';
// TV-IDLE-HANGS-THE-DRAWINGS
// The next one stands below this line, under a name of its own.
export { eveningHours } from './evening-hours.js';
// PAD-SETUP-NEEDS-THE-HOST
export { padSetup } from './pad-setup.js';
// ROOM-SAYS-A-HELPER-COMES
export { helperLine } from './helper-line.js';
