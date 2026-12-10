import { expect, it } from 'vitest';
import { rowVenueLabel } from '../../src/data/venues';

it.each([
  ['dated conference', 'Conference on Robot Learning', 'Nov 2025', 'CoRL 2025'],
  ['RA-L issue', 'RA-L 2025', '', 'RA-L 2025'],
  ['workshop', 'ICRA 2025 Folding Workshop (OpenReview)', '', 'ICRA 2025 Folding Workshop'],
  ['thesis', 'Example University dissertation', '', 'PhD thesis'],
  ['preprint', 'Under submission', '2025', 'arXiv'],
])('uses the Classic row label for %s', (_, venue, publishing_date, label) => {
  expect(rowVenueLabel({ id: 'paper', title: 'Paper folds', venue, publishing_date })).toBe(label);
});
