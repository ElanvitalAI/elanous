// DOCS-BOARD-STAMPS-AND-VOTES — application-entry evidence for hidden dot rounds, stamps, and durable voter IDs.
import { endRound, placeDot, placeStamp, retractDot, sortSection, startRound, visibleCount, type BoardNote } from '../../../design/docs/board-voting.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const votesOf = (note: BoardNote) => note.customData?.elanous?.votes ?? [];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-BOARD-STAMPS-AND-VOTES',
  title: 'Two participants spend three hidden dots each, then the ended round reveals and sorts notes while stamps remain available',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('design.board.stamps-votes', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };

    const round = startRound('round-1', { Ada: 3, Ben: 3 });
    let notes: readonly BoardNote[] = [{ id: 'other' }, { id: 'popular' }];
    for (const voter of ['Ada', 'Ada', 'Ada', 'Ben']) notes = placeDot(notes, round, 'popular', voter);
    notes = retractDot(notes, round, 'popular', 'Ben');
    check('retract returns Ben dot before it is replaced', votesOf(notes[1]!).length, 3);
    notes = placeDot(notes, round, 'popular', 'Ben');
    for (const voter of ['Ben', 'Ben']) notes = placeDot(notes, round, 'other', voter);

    const hiddenForBoth = ['Ada', 'Ben'].every(() => visibleCount(notes[1]!, round) === null && visibleCount(notes[0]!, round) === null);
    check('C1 counts hidden from both participants while round runs', hiddenForBoth, true);

    const beforeOverage = notes;
    notes = placeDot(notes, round, 'other', 'Ada');
    check('C2 Ada cannot exceed three dots', notes === beforeOverage, true);
    const beforeBenOverage = notes;
    notes = placeDot(notes, round, 'popular', 'Ben');
    check('C2 Ben cannot exceed three dots', notes === beforeBenOverage, true);
    const beforeUnknown = notes;
    notes = placeDot(notes, round, 'popular', 'Casey');
    check('unconfigured participant has no allowance', notes === beforeUnknown, true);
    check('persisted voter IDs include every dot', notes.flatMap(votesOf).map(vote => vote.voterId).sort(), ['Ada', 'Ada', 'Ada', 'Ben', 'Ben', 'Ben']);

    // A departure does not delete the vote record: Ben is no longer active, but his four-dot contribution remains.
    const departedVoterIds = votesOf(notes[1]!).map(vote => vote.voterId);
    const ended = endRound(round);
    check('E1 departed Ben remains counted', [departedVoterIds.includes('Ben'), visibleCount(notes[1]!, ended)], [true, 4]);
    check('C1 ended popular note says four', visibleCount(notes[1]!, ended), 4);
    check('ended section sorts by votes', sortSection(notes, ended, ['other', 'popular']).map(note => note.id), ['popular', 'other']);
    check('E2 ending twice is unchanged', endRound(ended), ended);

    let stamped = placeStamp(notes[1]!, 'Ada', '👍', 'A');
    for (const mark of ['❓', '❗', '✅', 'A']) stamped = placeStamp(stamped, 'Ada', mark, 'A');
    stamped = placeStamp(stamped, 'Ben', 'B', 'B');
    stamped = placeStamp(stamped, 'Ben', '👍', 'B');
    check('stamps accept four marks and each participant initial at any time', stamped.customData?.elanous?.stamps, [
      { voterId: 'Ada', mark: '👍' }, { voterId: 'Ada', mark: '❓' }, { voterId: 'Ada', mark: '❗' },
      { voterId: 'Ada', mark: '✅' }, { voterId: 'Ada', mark: 'A' }, { voterId: 'Ben', mark: 'B' }, { voterId: 'Ben', mark: '👍' },
    ]);

    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
