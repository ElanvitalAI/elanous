/** What runs now, for the activity strip and the terminal list. `event` has no index in the log store, so without a time
 *  window the daemon reads the whole table on its one event loop (measured 12-24 on 1.48 M rows: 407 ms → 8 ms). */
export const progressFramesPath = (limit = 200): string => `/v1/logs?event=headless.progress-frame&since=30m&limit=${limit}`;
