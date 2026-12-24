import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppSidebar from '../AppSidebar';
import RecentDirectories from '../RecentDirectories';

const firstAlbumPath = '/photos/first';
const secondAlbumPath = '/photos/second';

describe('RecentDirectories', () => {
  let recentDirectories: string[];

  beforeEach(() => {
    recentDirectories = [firstAlbumPath, secondAlbumPath];
    window.electronAPI.getRecentDirectories = vi.fn(async () => [
      ...recentDirectories,
    ]);
    window.electronAPI.removeRecentDirectory = vi.fn(async (path: string) => {
      recentDirectories = recentDirectories.filter(
        (directory) => directory !== path
      );
      return { success: true };
    });
    window.electronAPI.clearRecentDirectories = vi.fn(async () => {
      recentDirectories = [];
      return { success: true };
    });
  });

  const renderWithSidebar = () =>
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <AppSidebar />
        <RecentDirectories onSelectDirectory={vi.fn()} />
      </MemoryRouter>
    );

  it('notifies the sidebar when a recent directory is removed', async () => {
    renderWithSidebar();

    await waitFor(() => {
      expect(screen.getAllByTitle(firstAlbumPath)).toHaveLength(2);
    });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove first from recent directories',
      })
    );

    await waitFor(() => {
      expect(screen.queryAllByTitle(firstAlbumPath)).toHaveLength(0);
    });
  });

  it('notifies the sidebar when all recent directories are cleared', async () => {
    renderWithSidebar();

    await waitFor(() => {
      expect(screen.getAllByTitle(firstAlbumPath)).toHaveLength(2);
      expect(screen.getAllByTitle(secondAlbumPath)).toHaveLength(2);
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Clear all recent directories' })
    );

    await waitFor(() => {
      expect(screen.queryAllByTitle(firstAlbumPath)).toHaveLength(0);
      expect(screen.queryAllByTitle(secondAlbumPath)).toHaveLength(0);
    });
  });
});
