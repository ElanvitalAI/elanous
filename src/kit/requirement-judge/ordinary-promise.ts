import type { CellIn } from '../../judge-butler/done-when.js';
import { sensitiveContract } from '../cell-proof/sensitive.js';
import type { GoalContract } from '../goal-contract/index.js';
import { restrictedCell } from './contract-review.js';
import { promiseOrdinary } from './record-eligibility.js';

/** Nothing in what a cell promises is about money, secrets, permissions, deletion or customers, by any of the lists the judge has, and its
 *  author said «none» for every core row: «unknown» is not «none». Only the title, the completion line and the rows count, not the body. */
export const ordinaryPromise = (cell: CellIn, contract: GoalContract): boolean =>
  promiseOrdinary(cell, contract) && !sensitiveContract(contract) && !restrictedCell({ id: cell.id, title: cell.title, doneCriterion: cell.doneCriterion, contract });
