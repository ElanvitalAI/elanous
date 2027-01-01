// Three places of the judge each had a list of their own for «money, secrets, permissions, deletion or customers». A cell about a class code was in
// none (signed 12-31), while a scene cell that only quoted «security4=none», or a promise that something «돈다» (runs), counted as sensitive.
import type { SimWorldScenario } from '../types.js';
import { judgeSigns, type Case } from './JUDGE-READS-EDGE-RULING.js';

const clear = { findings: [], rows: [], says: [] } as const;
const waits = (cell: string, promise: string): Case => ({ ...clear, cell, promise, signs: false, refusal: 'it has no held proof yet' });
const signs = (cell: string, promise: string): Case => ({ ...clear, cell, promise, signs: true });
export const simWorldScenarios: readonly SimWorldScenario[] = [judgeSigns('ONE-LIST-OF-SENSITIVE-WORDS',
  'One list says which cells are sensitive, and a word that only looks like it counts for nothing', [
    // Words no list knew.
    waits('CODE-AGAIN', 'The same class code connects again after a lost answer'),
    waits('CODE-KOREAN', '수업 코드를 다시 넣으면 같은 자리로 돌아온다'),
    waits('BOX-OPENS', 'The vault opens on the new computer'),
    waits('NAME-OF-A-KEY', 'A credential is asked for by its name'),
    // Words that one list knew and another did not.
    waits('GIVEN-BACK', '돈을 돌려받는 길이 화면에 있다'),
    waits('MASKED', 'MASK_PASSWORD_VALUES hides the typed letters'),
    // A price, a credit or a subscription counts with what is done to it.
    waits('PRICE-FIRST', 'Every step shows its price first'),
    waits('PLAN-CHANGED', '구독을 바꾸면 다음 달부터 적용된다'),
    signs('PRICE-IN-A-LIST', 'A sentence may begin with a price such as five'),
    signs('OWN-SEATS', 'The committed row of a real run on subscriptions says which points were found, and a person agrees'),
    // Only looks like it.
    signs('QUOTES-A-FIELD', 'The scene covers C1 [judge/ANOTHER, security4=none] and its event'),
    signs('IT-RUNS', '매일의 카나리가 저장소에서 돈다'),
    signs('HOW-FULL', 'The line says 4,200 / 10,000 tokens used'),
  ])];
