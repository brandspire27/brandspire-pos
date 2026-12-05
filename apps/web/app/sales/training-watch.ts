/** Browser video played ranges are sorted and, unlike the playhead, do not count skipped sections. */
export function watchedPercentage(ranges: Pick<TimeRanges, 'length' | 'start' | 'end'>, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  let lastEnd = 0;
  let watched = 0;
  for (let index = 0; index < ranges.length; index++) {
    const start = Math.max(0, lastEnd, ranges.start(index));
    const end = Math.min(duration, ranges.end(index));
    if (end > start) {
      watched += end - start;
      lastEnd = end;
    }
  }
  return Math.min(100, watched / duration * 100);
}
