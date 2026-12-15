import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FilterPanel from '../FilterPanel';
import { useFilterStore } from '../../../stores/filterStore';

describe('FilterPanel search', () => {
  beforeEach(() => {
    useFilterStore.setState({
      searchQuery: '',
      dateRange: { start: null, end: null },
    });
  });

  it('updates the filter search query when text is entered', async () => {
    const user = userEvent.setup();

    render(<FilterPanel onClose={() => {}} />);

    await user.type(
      screen.getByRole('searchbox', { name: 'Search photos' }),
      'beach'
    );

    expect(useFilterStore.getState().searchQuery).toBe('beach');
  });

  it('keeps date input values in the local calendar', () => {
    const { container } = render(<FilterPanel onClose={() => {}} />);

    const endDateInput = container.querySelectorAll('input[type="date"]')[1];
    expect(endDateInput).toBeDefined();
    fireEvent.change(endDateInput, { target: { value: '2026-09-20' } });

    expect(useFilterStore.getState().dateRange.end).toEqual(
      new Date(2026, 8, 20)
    );
    expect((endDateInput as HTMLInputElement).value).toBe('2026-09-20');
  });
});
