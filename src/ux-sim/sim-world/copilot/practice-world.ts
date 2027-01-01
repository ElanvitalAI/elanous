// demo-PRACTICE-10MIN — the sim bodies' answers for the three Practice tracks (graphs/policies/copilot-practice.yaml). The folder
// starts EMPTY: the daemon door seeds it. The brain's clarify answer here is a decoy — a practice run must keep the track's own
// checks (the scene asserts the `clarified` event is the preset, not this). The judge reads the artifact for the named words.
import type { CopilotPracticeTrack } from '../../../copilot/practice.js';
import type { SimGoal } from './copilot-world.js';

const DECOY_CLARIFY = { deliverable: 'decoy', constraints: [], questions: [], doneWhen: [{ id: 'd1', kind: 'file', path: 'decoy.txt' }] };

const VARIANT = (fill: string, headline: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">
  <rect width="600" height="400" fill="#fafafa"/>
  <rect x="60" y="80" width="480" height="260" fill="#ffffff" stroke="${fill}" stroke-width="4"/>
  <rect x="60" y="40" width="480" height="60" fill="${fill}"/>
  <text x="300" y="80" font-family="sans-serif" font-size="28" fill="#ffffff" text-anchor="middle">${headline}</text>
  <rect x="100" y="250" width="160" height="70" fill="#dddddd"/><text x="180" y="292" text-anchor="middle">Counter</text>
  <rect x="340" y="130" width="160" height="100" fill="#eeeeee"/><text x="420" y="185" text-anchor="middle">Screen</text>
</svg>
`;

const BY_TRACK: Record<string, Omit<SimGoal, 'id' | 'goal' | 'files' | 'clarify'>> = {
  'mice-rfp': {
    plan: { parts: [{ id: 'p1', title: 'Scored proposal outline', kind: 'doc', brief: 'Read rfp.md; write outline.md as one scored table, one row per requirement, and a Total row.', dependsOn: [], checks: ['c1', 'c2', 'c3'] }] },
    judge: { 'Does outline.md hold one table row for each requirement R1 to R6 in rfp.md, each scored 1 to 5, and a Total row with their sum?': ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'Total'] },
    correct: { p1: { 'outline.md': '# Proposal outline\n\n| Section | What we propose | RFP requirement | Score (1-5) |\n|---|---|---|---|\n| Concept | «Small home, big life» | R1 | 4 |\n| Floor plan | Loop route, two lounges | R2 | 4 |\n| Seminars | Eight talks in three days | R3 | 5 |\n| Marketing | Online, outdoor, partners | R4 | 3 |\n| Operations | Staffing, safety, access | R5 | 4 |\n| Budget | 430,000,000 KRW by area | R6 | 4 |\n| Total | | | 24 |\n' } },
    flawed: { p1: { 'outline.md': '# Outline\n\n| Section | Score |\n|---|---|\n| Concept | 4 |\n' } },
  },
  'design-booth': {
    plan: { parts: [{ id: 'p1', title: 'Three booth variants', kind: 'design', brief: 'Make variant-a/b/c.svg from booth.svg (same layout, new colours and headline) and variants.md.', dependsOn: [], checks: ['c1', 'c2', 'c3', 'c4', 'c5'] }] },
    judge: { 'Do variant-a.svg, variant-b.svg and variant-c.svg keep the booth layout of booth.svg while each uses a different colour scheme and headline?': ['<svg', 'Counter', 'Screen'] },
    correct: { p1: {
      'variant-a.svg': VARIANT('#0b6e4f', 'Green Living'), 'variant-b.svg': VARIANT('#b23a48', 'Warm Home'), 'variant-c.svg': VARIANT('#2b59c3', 'Calm Blue'),
      'variants.md': '- variant-a.svg — green and white, «Green Living», for eco-minded families\n- variant-b.svg — red and cream, «Warm Home», for first-home buyers\n- variant-c.svg — blue and grey, «Calm Blue», for small-flat renters\n',
    } },
    flawed: { p1: { 'variant-a.svg': VARIANT('#0b6e4f', 'Green Living') } },
  },
  'mgmt-notice': {
    plan: { parts: [{ id: 'p1', title: 'Exhibitor move-in notice', kind: 'doc', brief: 'Write notice.md from guideline.md only; mark what it does not give as «확인 필요».', dependsOn: [], checks: ['c1', 'c2', 'c3'] }] },
    judge: { 'Does notice.md give exhibitors the move-in date and hours, Loading Dock B, the vehicle and booth rules and the move-out time from guideline.md, and mark parking and the on-site contact as «확인 필요» because the guideline does not give them?': ['May 13', 'Loading Dock B', '30 minutes', '4 m', '18:30', 'Parking: 확인 필요', 'contact: 확인 필요'] },
    correct: { p1: { 'notice.md': '# Move-in notice for exhibitors\n\n- Move-in: May 13, 08:00–20:00, through Loading Dock B (north side).\n- Vehicles: 30 minutes at the dock, unload only; forklifts by the venue crew.\n- Booths: no floor drilling, height up to 4 m, fire-retardant materials only. Power on at 14:00.\n- Move-out: May 16, 18:30–23:00 (nothing leaves before 18:00).\n- Parking: 확인 필요\n- On-site contact: 확인 필요\n' } },
    flawed: { p1: { 'notice.md': '# Move-in notice\n\n- Move-in: May 13. Parking in lot C.\n' } },
  },
  'mgmt-quote': {
    plan: { parts: [{ id: 'p1', title: 'Quote sheet and its check', kind: 'data', brief: 'Build quote.csv with XLOOKUP prices and SUMIFS vendor totals; write check.md with the values on the sample rows.', dependsOn: [], checks: ['c1', 'c2', 'c3'] }] },
    judge: { 'Does check.md give the vendor totals Rental Co 1,050,000 and Print Co 300,000 and the grand total 1,350,000, matching items.csv and orders.csv?': ['Rental Co', '1,050,000', 'Print Co', '300,000', '1,350,000'] },
    correct: { p1: {
      'quote.csv': 'vendor,code,qty,unit_price,amount\nRental Co,A-01,10,"=XLOOKUP(B2,items!A:A,items!C:C)","=C2*D2"\nRental Co,A-02,40,"=XLOOKUP(B3,items!A:A,items!C:C)","=C3*D3"\nPrint Co,A-03,6,"=XLOOKUP(B4,items!A:A,items!C:C)","=C4*D4"\nRental Co,A-04,15,"=XLOOKUP(B5,items!A:A,items!C:C)","=C5*D5"\nPrint Co,A-03,4,"=XLOOKUP(B6,items!A:A,items!C:C)","=C6*D6"\nRental Co total,,,,"=SUMIFS(E2:E6,A2:A6,""Rental Co"")"\nPrint Co total,,,,"=SUMIFS(E2:E6,A2:A6,""Print Co"")"\n',
      'check.md': '# Check on the sample rows\n\n- Lines: 450,000 · 480,000 · 180,000 · 120,000 · 120,000\n- Rental Co total: 1,050,000\n- Print Co total: 300,000\n- Grand total: 1,350,000\n',
    } },
    flawed: { p1: { 'quote.csv': 'vendor,code,qty,amount\nRental Co,A-01,10,450000\n', 'check.md': '# Check\n\n- Rental Co total: 930,000\n' } },
  },
  'mgmt-fnb': {
    plan: { parts: [{ id: 'p1', title: 'F&B plan', kind: 'data', brief: 'Write menu.md and quantities.csv for 180 people within 5,400,000 KRW.', dependsOn: [], checks: ['c1', 'c2', 'c3'] }] },
    judge: { 'Do menu.md and quantities.csv plan one lunch and two coffee breaks for 180 people with at least 18 vegetarian lunches, and is the grand total at most 5,400,000 KRW?': ['Lunch box', 'Vegetarian', '162', '18', 'Coffee break', '5400000'] },
    correct: { p1: {
      'menu.md': '# Opening day F&B\n\n- 10:30 Coffee break: coffee, tea, fruit, cookies\n- 12:00 Lunch: bulgogi lunch box; vegetarian tofu lunch box (18)\n- 15:30 Coffee break: coffee, tea, rice cakes\n',
      'quantities.csv': 'item,per person,quantity,unit cost,total\nLunch box,1,162,18000,2916000\nVegetarian lunch box,1,18,18000,324000\nCoffee break 10:30,1,180,6000,1080000\nCoffee break 15:30,1,180,6000,1080000\nGrand total,,,,5400000\n',
    } },
    flawed: { p1: { 'menu.md': '# F&B\n\n- Lunch for 150\n', 'quantities.csv': 'item,quantity\nLunch box,150\n' } },
  },
};

/** The SimGoal for one Practice track: the track's own goal, an EMPTY folder (the door seeds it), scripted plan, judge and bodies. */
export function practiceSimGoal(track: CopilotPracticeTrack): SimGoal {
  const rest = BY_TRACK[track.id];
  if (!rest) throw new Error(`no sim answers for practice track ${track.id}`);
  return { id: `P-${track.id}`, goal: track.goal, files: {}, clarify: DECOY_CLARIFY, ...rest };
}
