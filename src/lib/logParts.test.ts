import { expect, it } from 'vitest';
import { splitLog } from './logParts';

it('splits by lines, keeps every line and repeats the CSV header', () => {
  expect(splitLog('a\nb\n\nc\n', 'combined', 2)).toEqual(['a\nb', 'c']);
  expect(splitLog('timestamp,ip\n1,x\n2,y\n3,z', 'csv', 2)).toEqual(['timestamp,ip\n1,x\n2,y', 'timestamp,ip\n3,z']);
  expect(splitLog('aaaa\nbbbb', 'json', 10, 5)).toEqual(['aaaa', 'bbbb']);
  expect(splitLog('\n', 'json')).toEqual([]);
});
