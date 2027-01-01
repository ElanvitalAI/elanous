/** What a failure says, without what changes on every run by itself (how long it took, when, ids, temporary folders).
 *  Counts and values stay: five failing tests and then three is a step forward. Two equal marks = the same failure. */
export const failureMark = (text: string): string => text
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, '<time>')
  .replace(/ ?\[\d+(\.\d+)?m?s\]/g, '')   // a test runner leaves this out when the test took no time at all
  .replace(/\b\d+(\.\d+)?\s?m?s\b/g, '<took>')
  .replace(/\b[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '<id>')
  .replace(/\/(?:private\/)?(?:tmp|var\/folders)\/[^\s"':)]+/g, '<tmp>')
  .replace(/\b(pid|port)[ =:]+\d+/gi, '$1');
