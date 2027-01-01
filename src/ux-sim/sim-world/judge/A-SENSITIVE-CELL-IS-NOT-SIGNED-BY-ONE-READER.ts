// By 12-31 fourteen cells about permissions, lost data, money or customers were green with one reader: a cell without a held scene proof left the
// judge's proof road before DIRECTOR's reading was asked for, and the older road signed it. Every cell here has all the older road asks for.
import type { SimWorldScenario } from '../types.js';
import { judgeSigns, type Case } from './JUDGE-READS-EDGE-RULING.js';

const clear = { findings: [], rows: [], says: [] } as const;
const waits = (cell: string, promise: string, word?: Case['word']): Case => ({ ...clear, cell, promise, signs: false, refusal: 'it has no held proof yet', ...(word ? { word } : {}) });
export const simWorldScenarios: readonly SimWorldScenario[] = [judgeSigns('A-SENSITIVE-CELL-IS-NOT-SIGNED-BY-ONE-READER',
  'A cell about money, secrets, permissions, deletion or customers is not signed without a held proof and its reading', [
    { ...clear, cell: 'TEN-LINES', signs: true, promise: 'The list shows ten lines' },
    // Each of the lists knows one of these words that another list does not.
    waits('PAID-ONCE', 'A payment is made once'),
    waits('LIST-OF-BILLS', 'Customers see the list of their bills'),
    waits('SIGN-IN-ENDS', 'A token of yesterday opens nothing'),
    waits('KEPT-APART', 'Security-4 files are read again'),
    // The author's own word counts without any word in the text, and «unknown» is not «none».
    waits('FILE-SPACE', 'The file space stays with its owner', 'authz'),
    waits('DRAFT-STAYS', 'A draft survives the restart', 'data-loss'),
    waits('NOT-YET-SAID', 'The import takes the result only', 'unknown'),
  ])];
