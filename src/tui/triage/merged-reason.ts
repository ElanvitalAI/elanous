/** MAIL-TRIAGE-TASKQUEUE — a queue cancel with this reason means «merged into an open task»: the mail is settled as absorbed
 *  (seen · done · acked by id) by the arrival watcher. Shared by the triage wire and the steward repeat fold. */
export const TRIAGE_MERGED_CANCEL_REASON = 'triage-merged';
