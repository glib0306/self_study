/** Same colour index the main process assigns to a course (reports.ts courseHue). */
export function courseHueOf(courseId: string): number {
  let h = 0;
  for (let i = 0; i < courseId.length; i += 1) h = (h * 31 + courseId.charCodeAt(i)) >>> 0;
  return h % 6;
}
