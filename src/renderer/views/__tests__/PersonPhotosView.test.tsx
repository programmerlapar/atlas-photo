import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PersonPhotosView from '../PersonPhotosView';
import { usePhotoStore } from '../../stores/photoStore';

const { navigate, personId } = vi.hoisted(() => ({
  navigate: vi.fn(),
  personId: 'person-1',
}));

vi.mock('react-router-dom', () => ({ useParams: () => ({ personId }) }));
vi.mock('../../hooks/useMotionNavigate', () => ({
  useMotionNavigate: () => navigate,
}));
vi.mock('../../components/gallery', () => ({
  PhotoGrid: ({
    photos,
    onPhotoClick,
    selectionMode,
    selectedPhotoIds = [],
    onToggleSelect,
  }: {
    photos: Array<{ id: string; filename: string }>;
    onPhotoClick: (photo: (typeof photos)[number]) => void;
    selectionMode?: boolean;
    selectedPhotoIds?: string[];
    onToggleSelect?: (photo: (typeof photos)[number]) => void;
  }) => (
    <div>
      {photos.map((photo) => (
        <button
          key={photo.id}
          aria-pressed={
            selectionMode ? selectedPhotoIds.includes(photo.id) : undefined
          }
          onClick={() =>
            selectionMode ? onToggleSelect?.(photo) : onPhotoClick(photo)
          }
        >
          {photo.filename}
        </button>
      ))}
    </div>
  ),
}));

describe('PersonPhotosView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePhotoStore.getState().clearPhotos();
    window.electronAPI.getPeopleGroups = vi.fn(async () => [
      {
        id: 'person-1',
        name: 'Alex',
        photoPaths: ['/library/alex.jpg'],
        faceCount: 1,
      },
    ]);
    window.electronAPI.getLibraryPhotos = vi.fn(async () => [
      { id: 'alex-photo', path: '/library/alex.jpg', filename: 'alex.jpg' },
      { id: 'other-photo', path: '/library/other.jpg', filename: 'other.jpg' },
    ]);
    window.electronAPI.getRecentDirectories = vi.fn(async () => ['/library']);
    window.electronAPI.getFaceScanQueue = vi.fn(async () => ({
      photos: [],
      total: 2,
      checked: 2,
      failed: 0,
    }));
    window.electronAPI.renamePerson = vi.fn(async () => []);
    window.electronAPI.mergePeople = vi.fn(async () => []);
    window.electronAPI.setPersonCover = vi.fn(async () => []);
    window.electronAPI.forgetPerson = vi.fn(async () => []);
  });

  it('shows only this person’s photos and opens detail with a return path', async () => {
    const user = userEvent.setup();
    render(<PersonPhotosView />);

    expect(
      await screen.findByRole('heading', { name: 'Alex' })
    ).toBeInTheDocument();
    expect(screen.getByText('Scan complete')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'alex.jpg' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'other.jpg' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'alex.jpg' }));
    expect(navigate).toHaveBeenCalledWith('/detail/YWxleC1waG90bw', {
      state: {
        returnTo: { pathname: '/people/person-1', scrollTop: 0 },
        photoIds: ['alex-photo'],
      },
    });
    expect(usePhotoStore.getState().photos).toEqual([
      { id: 'alex-photo', path: '/library/alex.jpg', filename: 'alex.jpg' },
      { id: 'other-photo', path: '/library/other.jpg', filename: 'other.jpg' },
    ]);
  });

  it('preserves the route and offers retry when library loading fails', async () => {
    const user = userEvent.setup();
    window.electronAPI.getLibraryPhotos = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValueOnce([
        { id: 'alex-photo', path: '/library/alex.jpg', filename: 'alex.jpg' },
      ]);
    render(<PersonPhotosView />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your people data is unchanged'
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('button', { name: 'alex.jpg' })
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(window.electronAPI.getLibraryPhotos).toHaveBeenCalledTimes(2)
    );
  });

  it('moves between person tabs with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<PersonPhotosView />);

    const photosTab = await screen.findByRole('tab', { name: 'Photos' });
    photosTab.focus();
    await user.keyboard('{ArrowRight}');

    const infoTab = screen.getByRole('tab', { name: 'Info' });
    expect(infoTab).toHaveAttribute('aria-selected', 'true');
    expect(infoTab).toHaveFocus();
  });

  it('confirms duplicate-name merges and preserves the draft when kept separate', async () => {
    const user = userEvent.setup();
    window.electronAPI.getPeopleGroups = vi.fn(async () => [
      {
        id: 'person-1',
        name: '',
        photoPaths: ['/library/alex.jpg'],
        faceCount: 1,
      },
      {
        id: 'person-2',
        name: 'Sam',
        photoPaths: ['/library/sam-1.jpg', '/library/sam-2.jpg'],
        faceCount: 2,
      },
    ]);
    render(<PersonPhotosView />);

    await user.click(await screen.findByRole('button', { name: 'Rename' }));
    await user.type(screen.getByLabelText('Person name'), 'Sam');
    await user.click(screen.getByRole('button', { name: 'Save name' }));

    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('Sam already has this name and 2 photos');
    expect(prompt).toHaveTextContent('Merge this group’s 1 photo');
    expect(window.electronAPI.renamePerson).not.toHaveBeenCalled();
    await user.click(
      within(prompt).getByRole('button', { name: 'Keep separate' })
    );
    expect(screen.getByLabelText('Person name')).toHaveValue('Sam');
    expect(window.electronAPI.mergePeople).not.toHaveBeenCalled();
  });

  it('confirms a selected merge and requires confirmation before removing a person', async () => {
    const user = userEvent.setup();
    const remainingGroup = {
      id: 'person-2',
      name: 'Sam',
      photoPaths: ['/library/sam-1.jpg', '/library/sam-2.jpg'],
      faceCount: 2,
    };
    window.electronAPI.getPeopleGroups = vi.fn(async () => [
      {
        id: 'person-1',
        name: 'Alex',
        photoPaths: ['/library/alex.jpg'],
        faceCount: 1,
      },
      remainingGroup,
    ]);
    window.electronAPI.mergePeople = vi.fn(async () => [remainingGroup]);

    render(<PersonPhotosView />);
    await user.click(await screen.findByRole('button', { name: 'Merge' }));
    await user.click(screen.getByRole('button', { name: /Sam2 photos/ }));
    const mergePrompt = await screen.findByRole('alertdialog');
    await user.click(
      within(mergePrompt).getByRole('button', { name: 'Merge people' })
    );
    expect(window.electronAPI.mergePeople).toHaveBeenCalledWith(
      'person-1',
      'person-2'
    );
    expect(navigate).toHaveBeenCalledWith('/people/person-2', {
      replace: true,
    });

    await user.click(
      await screen.findByRole('button', { name: 'Remove from People' })
    );
    const removePrompt = await screen.findByRole('alertdialog');
    expect(window.electronAPI.forgetPerson).not.toHaveBeenCalled();
    await user.click(
      within(removePrompt).getByRole('button', { name: 'Cancel' })
    );
    expect(window.electronAPI.forgetPerson).not.toHaveBeenCalled();
  });

  it('lets the user choose and persist a different profile thumbnail', async () => {
    const user = userEvent.setup();
    const originalGroup = {
      id: 'person-1',
      name: 'Alex',
      photoPaths: ['/library/alex.jpg', '/library/other.jpg'],
      faceCount: 1,
    };
    const updatedGroup = {
      ...originalGroup,
      coverPhotoPath: '/library/other.jpg',
    };
    window.electronAPI.getPeopleGroups = vi.fn(async () => [originalGroup]);
    window.electronAPI.getLibraryPhotos = vi.fn(async () => [
      { id: 'alex-photo', path: '/library/alex.jpg', filename: 'alex.jpg' },
      { id: 'other-photo', path: '/library/other.jpg', filename: 'other.jpg' },
    ]);
    window.electronAPI.setPersonCover = vi.fn(async () => [updatedGroup]);

    render(<PersonPhotosView />);
    await user.click(
      await screen.findByRole('button', { name: 'Change thumbnail' })
    );
    const picker = await screen.findByRole('dialog');
    await user.click(within(picker).getByRole('button', { name: 'other.jpg' }));
    await user.click(
      within(picker).getByRole('button', { name: 'Use as thumbnail' })
    );

    expect(window.electronAPI.setPersonCover).toHaveBeenCalledWith(
      'person-1',
      '/library/other.jpg'
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Person thumbnail updated'
    );
    expect(
      document.querySelector('.person-profile-cover img')?.getAttribute('src')
    ).toContain('L2xpYnJhcnkvb3RoZXIuanBn');
  });

  it('keeps the selected thumbnail and offers retry if saving fails', async () => {
    const user = userEvent.setup();
    const group = {
      id: 'person-1',
      name: 'Alex',
      photoPaths: ['/library/alex.jpg', '/library/other.jpg'],
      faceCount: 1,
    };
    window.electronAPI.getPeopleGroups = vi.fn(async () => [group]);
    window.electronAPI.getLibraryPhotos = vi.fn(async () => [
      { id: 'alex-photo', path: '/library/alex.jpg', filename: 'alex.jpg' },
      { id: 'other-photo', path: '/library/other.jpg', filename: 'other.jpg' },
    ]);
    window.electronAPI.setPersonCover = vi
      .fn()
      .mockRejectedValueOnce(new Error('storage unavailable'))
      .mockResolvedValueOnce([
        { ...group, coverPhotoPath: '/library/other.jpg' },
      ]);

    render(<PersonPhotosView />);
    await user.click(
      await screen.findByRole('button', { name: 'Change thumbnail' })
    );
    let picker = await screen.findByRole('dialog');
    await user.click(within(picker).getByRole('button', { name: 'other.jpg' }));
    await user.click(
      within(picker).getByRole('button', { name: 'Use as thumbnail' })
    );

    picker = await screen.findByRole('dialog');
    expect(picker).toHaveTextContent('Your current thumbnail is unchanged');
    expect(
      within(picker).getByRole('button', { name: 'other.jpg' })
    ).toHaveAttribute('aria-pressed', 'true');
    await user.click(
      within(picker).getByRole('button', { name: 'Use as thumbnail' })
    );
    expect(window.electronAPI.setPersonCover).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByText('Person thumbnail updated.')
    ).toBeInTheDocument();
  });

  it('shows explicit review signals, face evidence, possible matches, and stored membership', async () => {
    const user = userEvent.setup();
    const person = {
      id: 'person-1',
      name: 'Alex',
      photoPaths: ['/library/alex.jpg', '/library/missing.jpg'],
      faceCount: 2,
      favorite: false,
      reviewStatus: 'unreviewed' as const,
    };
    const target = {
      id: 'person-2',
      name: 'Sam',
      photoPaths: ['/library/sam.jpg'],
      faceCount: 1,
      favorite: false,
      reviewStatus: 'unreviewed' as const,
    };
    const favoritedPerson = {
      ...person,
      favorite: true,
    };
    const reviewedPerson = {
      ...favoritedPerson,
      reviewStatus: 'reviewed' as const,
    };
    window.electronAPI.getPeopleGroups = vi.fn(async () => [person, target]);
    window.electronAPI.getPersonDetails = vi.fn(async () => ({
      group: person,
      faces: [
        {
          photoPath: '/library/alex.jpg',
          box: [0.1, 0.1, 0.2, 0.2] as [number, number, number, number],
          matchConfidence: null,
          confidenceLabel: 'not-scored' as const,
          matchExplanation: 'This face has not been matched to another face.',
          seenAt: '2026-12-24T12:00:00.000Z',
        },
      ],
      photoMembership: [
        {
          photoPath: '/library/alex.jpg',
          photoId: 'alex-photo',
          filename: 'alex.jpg',
          albumPath: '/library',
          available: true,
        },
        {
          photoPath: '/library/missing.jpg',
          filename: 'missing.jpg',
          albumPath: '/library',
          available: false,
        },
      ],
      lastSeen: [
        { photoPath: '/library/alex.jpg', seenAt: '2026-12-24T12:00:00.000Z' },
      ],
      possibleMatches: [
        {
          personId: 'person-2',
          name: 'Sam',
          faceCount: 1,
          confidence: 0.68,
          explanation:
            'Similar face descriptors suggest these people may be the same.',
        },
      ],
    }));
    window.electronAPI.getPersonFaceCrop = vi.fn(
      async () => '/cache/alex-face.jpg'
    );
    window.electronAPI.setPersonFavorite = vi.fn(async () => [
      favoritedPerson,
      target,
    ]);
    window.electronAPI.setPersonReviewStatus = vi.fn(async () => [
      reviewedPerson,
      target,
    ]);
    window.electronAPI.confirmPersonMatch = vi.fn(async () => [target]);

    render(<PersonPhotosView />);

    expect(await screen.findByRole('heading', { name: 'Alex' })).toBeInTheDocument();
    expect(
      screen.getByText('1 unavailable from saved libraries')
    ).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Info' }));
    expect(
      screen.getByRole('heading', { name: 'Face evidence' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Possible matches' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Last seen history' })
    ).toBeInTheDocument();
    expect(await screen.findByAltText('Face crop from alex.jpg')).toHaveAttribute(
      'src',
      expect.stringContaining('L2NhY2hlL2FsZXgtZmFjZS5qcGc')
    );

    await user.click(screen.getByRole('button', { name: 'Favorite' }));
    expect(window.electronAPI.setPersonFavorite).toHaveBeenCalledWith(
      'person-1',
      true
    );
    await user.click(screen.getByRole('button', { name: 'Mark reviewed' }));
    expect(window.electronAPI.setPersonReviewStatus).toHaveBeenCalledWith(
      'person-1',
      'reviewed'
    );

    await user.click(screen.getByRole('button', { name: 'Review match' }));
    const prompt = await screen.findByRole('alertdialog');
    expect(prompt).toHaveTextContent('Review possible match');
    await user.click(
      within(prompt).getByRole('button', { name: 'Confirm and merge' })
    );
    expect(window.electronAPI.confirmPersonMatch).toHaveBeenCalledWith(
      'person-1',
      'person-2'
    );
  });
});
