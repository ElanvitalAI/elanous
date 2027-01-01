// Conservative fallback: keep the guest's words and leave compound requests to the planner.
import type { GraphWish } from './plain-wishes.js';

const single = (text: string): boolean => !/[가-힣\n;；]/u.test(text) && !/(?:そして|それから|その後|また|さらに|并且|並且|然后|然後|另外|再(?:帮|幫|画|畫|写|寫|做)|[。！？!?].+\S)/u.test(text.trim());
const wish = (rank: number, graphId: string, seat: string, title: string, pattern: RegExp): GraphWish => ({
  rank, graphId, seat, title, wish: text => single(text) && pattern.test(text.trim()),
});
export const jaZhDrawing = wish(1000, 'guest-drawing', 'CXO', 'Draw a picture', /^(?:.+(?:を|の絵を)(?:描いて|かいて)(?:ください|下さい|ね)?|(?:请|請)?(?:画|畫)(?:一[只個个幅张張]?)?.+)[。.!！?？\s]*$/u);
export const jaZhBook = wish(1001, 'guest-book', 'CMO', 'Write in the guest book', /^(?=.*(?:芳名帳|ゲストブック|留言簿|留言册|留言冊))(?=.*(?:書いて|記入|残して|写|寫|留下)).+[。.!！?？\s]*$/u);
export const jaZhToast = wish(1002, 'guest-toast', 'CMO', 'Make a toast', /^(?=.*(?:乾杯|干杯|祝酒))(?=.*(?:ください|下さい|お願い|して|请|請|说|說|来|來)).+[。.!！?？\s]*$/u);
