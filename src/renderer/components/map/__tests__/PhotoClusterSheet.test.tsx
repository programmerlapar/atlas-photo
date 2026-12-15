import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { Photo } from '../../../../shared/types/photo';
import PhotoClusterSheet from '../PhotoClusterSheet';

vi.mock('../../../services/api', () => ({
  generateThumbnail: vi.fn().mockResolvedValue(null),
}));

const makePhoto = (id: string, date?: Date): Photo => ({
  id,
  path: `/photos/${id}.jpg`,
  filename: `${id}.jpg`,
  ...(date ? { metadata: { date } } : {}),
});

describe('PhotoClusterSheet', () => {
  it('renders photos newest first and puts Latest on the newest dated photo', () => {
    const newest = makePhoto('newest', new Date('2024-03-01'));
    const oldest = makePhoto('oldest', new Date('2024-01-01'));

    render(
      <PhotoClusterSheet
        photos={[oldest, newest]}
        onClose={vi.fn()}
        onPhotoSelect={vi.fn()}
      />
    );

    const photoButtons = screen.getAllByRole('button', { name: /^View / });
    expect(
      photoButtons.map((button) => button.getAttribute('aria-label'))
    ).toEqual(['View newest.jpg', 'View oldest.jpg']);
    expect(within(photoButtons[0]).getByText('Latest')).toBeInTheDocument();
    expect(
      within(photoButtons[1]).queryByText('Latest')
    ).not.toBeInTheDocument();
  });

  it('does not label an undated photo as Latest when a valid date exists', () => {
    const undated = makePhoto('undated');
    const dated = makePhoto('dated', new Date('2024-01-01'));

    render(
      <PhotoClusterSheet
        photos={[undated, dated]}
        onClose={vi.fn()}
        onPhotoSelect={vi.fn()}
      />
    );

    expect(
      within(screen.getByRole('button', { name: 'View dated.jpg' })).getByText(
        'Latest'
      )
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole('button', { name: 'View undated.jpg' })
      ).queryByText('Latest')
    ).not.toBeInTheDocument();
  });
});
