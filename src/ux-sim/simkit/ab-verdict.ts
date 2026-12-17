// PWA-SIMKIT-AB-TYPE-LEAK (OP 12-17 05:3x): the SimKit A/B verdict type, alone — no imports.
// The PWA design comparison (apps/pwa/src/components/design/DesignComparison.tsx) reads only the verdict of an A/B receipt. Importing
// it from ./ab.ts (a node runner: graph-runner → loop-agent → loops → budget) pulled 4,456 src files into the PWA type program
// (pwa-import-graph «real PWA sources resolve root imports» · cap 300). Browser code imports the verdict from here.
export type SimKitAbVerdict = 'b-better' | 'a-better' | 'tie' | 'b-regressed' | 'error';
export const SIMKIT_AB_VERDICTS: readonly SimKitAbVerdict[] = ['a-better', 'b-better', 'tie', 'b-regressed', 'error'];
