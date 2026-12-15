import { beforeEach, describe, expect, it } from 'vitest';
import type { Photo } from '../../../shared/types/photo';
import { useFilterStore } from '../filterStore';

const photoTaken = (date: string): Photo => ({
  id: date,
  path: `/photos/${date}.jpg`,
  filename: `${date}.jpg`,
  metadata: { date: new Date(date) },
});

describe('filterStore date range filtering', () => {
  beforeEach(() => {
    useFilterStore.setState({
      searchQuery: '',
      dateRange: { start: null, end: null },
      fileTypes: [],
      locationFilter: null,
      sortBy: 'date',
      sortOrder: 'desc',
      groupBy: 'date',
    });
  });

  it('includes photos taken later on the selected end date', () => {
    useFilterStore.getState().setDateRange(null, new Date('2026-09-20'));

    const selectedDayPhoto = photoTaken('2026-09-20T15:30:00.000Z');
    const nextDayPhoto = photoTaken('2026-09-21T00:00:00.000Z');

    expect(
      useFilterStore.getState().applyFilters([selectedDayPhoto, nextDayPhoto])
    ).toEqual([selectedDayPhoto]);
  });
});
