import { tryThree, type TryRow } from './try-three.js';

/** A chat comparison does not choose a winner: each button is a person's choice. */
export type ThreeWaysCard = {
  kind: 'three-ways';
  columns: readonly { row: TryRow; picture: string | null; pictureStatus: 'available' | 'not looked at' }[];
};

export function threeWaysRequest(say: string): boolean {
  return /세\s*방법으로\s*해\s*보/iu.test(say);
}

/** Adapter for the comparison card. The supplied ports still own guest lifecycle and transfers. */
export async function runThreeWaysChat(
  ways: readonly string[],
  ports: Omit<Parameters<typeof tryThree>[1], 'ask'> & {
    picture?(row: TryRow): Promise<string | null>;
    show(card: ThreeWaysCard): Promise<number | null>;
  },
): ReturnType<typeof tryThree> {
  return tryThree(ways, {
    ...ports,
    async ask(rows) {
      const columns = await Promise.all(rows.map(async row => {
        let picture: string | null = null;
        if (ports.picture && row.ok) {
          try { picture = await ports.picture(row); } catch { /* No picture was obtained. */ }
        }
        return { row, picture, pictureStatus: picture === null ? 'not looked at' as const : 'available' as const };
      }));
      return ports.show({ kind: 'three-ways', columns });
    },
  });
}
