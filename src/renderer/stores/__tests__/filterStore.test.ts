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

  it('includes late selected-day photos but excludes early next-day photos', () => {
    useFilterStore.getState().setDateRange(null, new Date(2026, 8, 20));

    const selectedDayPhoto = photoTaken('2026-09-20T23:59:59.999');
    const nextDayPhoto = photoTaken('2026-09-21T00:00:00');

    expect(
      useFilterStore.getState().applyFilters([selectedDayPhoto, nextDayPhoto])
    ).toEqual([selectedDayPhoto]);
  });
});
