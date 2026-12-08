import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Photo } from '../../../../shared/types/photo';

const { generateThumbnail } = vi.hoisted(() => ({
  generateThumbnail: vi.fn(),
}));

vi.mock('../../../services/api', () => ({ generateThumbnail }));

import PhotoCard from '../PhotoCard';
import {
  cacheThumbnail,
  clearThumbnailCache,
  getCachedThumbnail,
} from '../../../cache/thumbCache';

describe('PhotoCard', () => {
  beforeEach(() => {
    clearThumbnailCache();
    vi.clearAllMocks();
  });

  it('evicts a broken cached preview and generates a fresh thumbnail once', async () => {
    const photo: Photo = {
      id: 'portrait-1',
      path: '/library/portrait.jpg',
      filename: 'portrait.jpg',
    };
    cacheThumbnail(photo.path, '/thumbnails/stale.jpg');
    generateThumbnail.mockResolvedValue('/thumbnails/refreshed.jpg');

    render(<PhotoCard photo={photo} />);
    const staleImage = await screen.findByRole('img', { name: 'portrait.jpg' });
    expect(staleImage.getAttribute('src')).toContain(
      'L3RodW1ibmFpbHMvc3RhbGUuanBn'
    );

    fireEvent.error(staleImage);

    await waitFor(() =>
      expect(generateThumbnail).toHaveBeenCalledWith(photo.path)
    );
    const refreshedImage = await screen.findByRole('img', {
      name: 'portrait.jpg',
    });
    expect(refreshedImage.getAttribute('src')).toContain(
      'L3RodW1ibmFpbHMvcmVmcmVzaGVkLmpwZw'
    );

    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fireEvent.error(refreshedImage);
    expect(generateThumbnail).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Image unavailable')).toBeInTheDocument();
    expect(getCachedThumbnail(photo.path)).toBeUndefined();
  });

  it('retries a regenerated thumbnail even when it has the same cache path', async () => {
    const photo: Photo = {
      id: 'portrait-2',
      path: '/library/portrait-2.jpg',
      filename: 'portrait-2.jpg',
      thumbnailPath: '/thumbnails/portrait-2.jpg',
    };
    generateThumbnail.mockResolvedValue(photo.thumbnailPath);
    render(<PhotoCard photo={photo} />);

    fireEvent.error(screen.getByRole('img', { name: photo.filename }));

    await waitFor(() => expect(generateThumbnail).toHaveBeenCalledOnce());
    expect(
      await screen.findByRole('img', { name: photo.filename })
    ).toBeInTheDocument();
  });
});
