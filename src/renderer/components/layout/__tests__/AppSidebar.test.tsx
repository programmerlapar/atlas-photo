import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AppSidebar from '../AppSidebar';
import { removeRecentDirectory } from '../../../services/api';
import { usePhotoStore } from '../../../stores/photoStore';
import type { Photo } from '../../../../shared/types/photo';

const albumPath = '/photos/vacation';
const firstAlbumPath = '/photos/first';
const secondAlbumPath = '/photos/second';

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
};

const createPhoto = (path: string): Photo => ({
  id: path,
  path,
  filename: path.split('/').pop() ?? path,
});

describe('AppSidebar', () => {
  const LocationProbe = () => {
    const location = useLocation();
    return (
      <output data-testid="location">
        {location.pathname}
        {location.search}
      </output>
    );
  };

  const LocationStateProbe = () => {
    const location = useLocation();
    return <output data-testid="location-state">{location.state?.from}</output>;
  };

  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    usePhotoStore.setState({
      photos: [],
      currentDirectory: null,
      isLoading: false,
      loadingProgress: null,
      error: null,
    });
  });

  it('keeps People selected on a person detail route', async () => {
    window.electronAPI.getRecentDirectories = vi.fn(async () => []);
    render(
      <MemoryRouter initialEntries={['/people/person-1']}>
        <AppSidebar />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'People' })
          .getAttribute('aria-current')
      ).toBe('page')
    );
  });

  it('opens the full settings surface while preserving the active collection route', async () => {
    window.electronAPI.getRecentDirectories = vi.fn(async () => []);
    render(
      <MemoryRouter initialEntries={['/gallery?view=all']}>
        <AppSidebar />
        <LocationProbe />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    expect(screen.getByTestId('location').textContent).toBe('/settings');
  });

  it('keeps the existing return route when Settings is already active', async () => {
    window.electronAPI.getRecentDirectories = vi.fn(async () => []);
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/settings',
            state: { from: '/gallery?view=all' },
          },
        ]}
      >
        <AppSidebar />
        <LocationProbe />
        <LocationStateProbe />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));

    expect(screen.getByTestId('location').textContent).toBe('/settings');
    expect(screen.getByTestId('location-state').textContent).toBe(
      '/gallery?view=all'
    );
  });

  it('removes an album immediately after it is removed from collections', async () => {
    let recentDirectories = [albumPath];
    window.electronAPI.getRecentDirectories = vi.fn(async () => [
      ...recentDirectories,
    ]);
    window.electronAPI.removeRecentDirectory = vi.fn(async (path: string) => {
      recentDirectories = recentDirectories.filter(
        (directory) => directory !== path
      );
      return { success: true };
    });

    render(
      <MemoryRouter initialEntries={['/albums']}>
        <AppSidebar />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTitle(albumPath)).toBeTruthy();
    });

    await removeRecentDirectory(albumPath);

    await waitFor(() => {
      expect(screen.queryByTitle(albumPath)).toBeNull();
    });
  });

  it('ignores an earlier scan result after another album is selected', async () => {
    const firstScan = createDeferred<{
      photos: Photo[];
      error: string | null;
    }>();
    const secondScan = createDeferred<{
      photos: Photo[];
      error: string | null;
    }>();
    window.electronAPI.getRecentDirectories = vi.fn(async () => [
      firstAlbumPath,
      secondAlbumPath,
    ]);
    window.electronAPI.scanDirectory = vi.fn((path: string) =>
      path === firstAlbumPath ? firstScan.promise : secondScan.promise
    );

    render(
      <MemoryRouter initialEntries={['/albums']}>
        <AppSidebar />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTitle(firstAlbumPath)).toBeTruthy();
      expect(screen.getByTitle(secondAlbumPath)).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle(firstAlbumPath));
    fireEvent.click(screen.getByTitle(secondAlbumPath));
    firstScan.resolve({
      photos: [createPhoto(`${firstAlbumPath}/photo.jpg`)],
      error: null,
    });

    await waitFor(() => {
      expect(usePhotoStore.getState()).toMatchObject({
        currentDirectory: secondAlbumPath,
        photos: [],
        isLoading: true,
        error: null,
        loadingProgress: { stage: 'scanning', current: 0, total: 0 },
      });
    });

    secondScan.resolve({
      photos: [createPhoto(`${secondAlbumPath}/photo.jpg`)],
      error: null,
    });

    await waitFor(() => {
      expect(usePhotoStore.getState()).toMatchObject({
        currentDirectory: secondAlbumPath,
        photos: [createPhoto(`${secondAlbumPath}/photo.jpg`)],
        isLoading: false,
        error: null,
        loadingProgress: null,
      });
    });
  });

  it('ignores an earlier scan error and cleanup after another album is selected', async () => {
    const firstScan = createDeferred<{
      photos: Photo[];
      error: string | null;
    }>();
    const secondScan = createDeferred<{
      photos: Photo[];
      error: string | null;
    }>();
    window.electronAPI.getRecentDirectories = vi.fn(async () => [
      firstAlbumPath,
      secondAlbumPath,
    ]);
    window.electronAPI.scanDirectory = vi.fn((path: string) =>
      path === firstAlbumPath ? firstScan.promise : secondScan.promise
    );

    render(
      <MemoryRouter initialEntries={['/albums']}>
        <AppSidebar />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByTitle(firstAlbumPath)).toBeTruthy();
      expect(screen.getByTitle(secondAlbumPath)).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle(firstAlbumPath));
    fireEvent.click(screen.getByTitle(secondAlbumPath));
    firstScan.reject(new Error('Unable to scan first album'));

    await waitFor(() => {
      expect(usePhotoStore.getState()).toMatchObject({
        currentDirectory: secondAlbumPath,
        isLoading: true,
        error: null,
        loadingProgress: { stage: 'scanning', current: 0, total: 0 },
      });
    });

    secondScan.resolve({ photos: [], error: null });

    await waitFor(() => {
      expect(usePhotoStore.getState()).toMatchObject({
        currentDirectory: secondAlbumPath,
        photos: [],
        isLoading: false,
        error: null,
        loadingProgress: null,
      });
    });
  });
});
