import assert from 'node:assert/strict';
import { watchedPercentage } from '../app/sales/training-watch.ts';

function ranges(values) {
  return { length: values.length, start: index => values[index][0], end: index => values[index][1] };
}

assert.equal(watchedPercentage(ranges([[90, 100]]), 100), 10, 'Seeking to the end only counts the segment played');
assert.equal(watchedPercentage(ranges([[0, 30], [70, 100]]), 100), 60, 'A skipped section remains unwatched');
assert.equal(watchedPercentage(ranges([[0, 80], [50, 100]]), 100), 100, 'Overlapping ranges count once');
assert.equal(watchedPercentage(ranges([[0, 105]]), 100), 100, 'Playback beyond the duration is capped');
assert.equal(watchedPercentage(ranges([]), NaN), 0, 'Progress waits for metadata');

console.log('Sales training watch range checks passed');
