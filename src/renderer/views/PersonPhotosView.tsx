import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarDays,
  Camera,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Heart,
  Grid2X2,
  Info,
  Layers3,
  List,
  Pencil,
  Search,
  ShieldCheck,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import { useMotionNavigate } from '../hooks/useMotionNavigate';
import { usePhotoStore } from '../stores/photoStore';
import { encodeFilePath, encodePhotoId } from '../utils/photoId';
import type {
  PersonDetails,
  PersonGroup,
  PersonPhotoMembership,
} from '../../shared/types/people';
import type { Photo } from '../../shared/types/photo';
import { Button, Card } from '../components/ui';
import { PhotoGrid } from '../components/gallery';
import PhotoCard from '../components/gallery/PhotoCard';

type AlbumGroup = {
  path: string;
  name: string;
  photos: Photo[];
  missingCount: number;
};

const getAlbumPath = (photoPath: string) =>
  photoPath.slice(
    0,
    Math.max(photoPath.lastIndexOf('/'), photoPath.lastIndexOf('\\'))
  );

const getAlbumName = (albumPath: string) =>
  albumPath.split(/[/\\]/).filter(Boolean).pop() || albumPath;

const getSavedAlbumPath = (photoPath: string, roots: string[]) => {
  const normalizedPhoto = photoPath.replace(/\\/g, '/');
  const matchingRoot = roots
    .map((root) => root.replace(/\\/g, '/').replace(/\/$/, ''))
    .filter(
      (root) =>
        normalizedPhoto === root || normalizedPhoto.startsWith(`${root}/`)
    )
    .sort((left, right) => right.length - left.length)[0];
  return matchingRoot ?? getAlbumPath(photoPath);
};

const PersonPhotosView = () => {
  const { personId } = useParams<{ personId: string }>();
  const navigate = useMotionNavigate();
  const setPhotos = usePhotoStore((state) => state.setPhotos);
  const setCurrentDirectory = usePhotoStore(
    (state) => state.setCurrentDirectory
  );
  const requestId = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [group, setGroup] = useState<PersonGroup | null>(null);
  const [groups, setGroups] = useState<PersonGroup[]>([]);
  const [details, setDetails] = useState<PersonDetails | null>(null);
  const [faceCrops, setFaceCrops] = useState<Record<string, string>>({});
  const [faceCropError, setFaceCropError] = useState<string | null>(null);
  const [photos, setPersonPhotos] = useState<Photo[]>([]);
  const [albumRoots, setAlbumRoots] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [scanStatus, setScanStatus] = useState<{
    total: number;
    checked: number;
    failed: number;
  } | null>(null);
  const [tab, setTab] = useState<'photos' | 'info'>('photos');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'oldest' | 'name'>('recent');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [activeAlbum, setActiveAlbum] = useState<string | null>(null);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [mergeTarget, setMergeTarget] = useState<PersonGroup | null>(null);
  const [mergePromptType, setMergePromptType] = useState<
    'duplicate' | 'manual' | 'suggestion'
  >('duplicate');
  const [mergePickerOpen, setMergePickerOpen] = useState(false);
  const [removePrompt, setRemovePrompt] = useState(false);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const [selectedCoverPath, setSelectedCoverPath] = useState<string | null>(
    null
  );
  const [coverSaving, setCoverSaving] = useState(false);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [favoriteSaving, setFavoriteSaving] = useState(false);
  const [reviewSaving, setReviewSaving] = useState(false);

  const load = async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(false);
    try {
      const [storedGroups, libraryPhotos, scanQueue, savedDirectories] =
        await Promise.all([
          window.electronAPI.getPeopleGroups(),
          window.electronAPI.getLibraryPhotos(),
          window.electronAPI.getFaceScanQueue('new').catch(() => null),
          window.electronAPI.getRecentDirectories().catch(() => []),
        ]);
      const selected =
        storedGroups.find((item) => item.id === personId) ?? null;
      const loadedDetails =
        selected && typeof window.electronAPI.getPersonDetails === 'function'
          ? await window.electronAPI.getPersonDetails(selected.id)
          : null;
      const membership =
        loadedDetails?.photoMembership ??
        selected?.photoPaths.map((photoPath) => ({
          photoPath,
          filename: photoPath.split(/[/\\]/).pop() || photoPath,
          albumPath: getAlbumPath(photoPath),
          available: false,
        })) ??
        [];
      const paths = new Set(membership.map((item) => item.photoPath));
      const matchingPhotos = libraryPhotos.filter((photo) =>
        paths.has(photo.path)
      );
      if (currentRequest !== requestId.current) return;
      setGroups(storedGroups);
      setDetails(loadedDetails);
      setGroup(loadedDetails?.group ?? selected);
      setPersonPhotos(matchingPhotos);
      setAlbumRoots(savedDirectories);
      setScanStatus(
        scanQueue
          ? {
              total: scanQueue.total,
              checked: scanQueue.checked,
              failed: scanQueue.failed,
            }
          : null
      );
      setNameDraft(selected?.name ?? '');
      setPhotos(libraryPhotos);
      setCurrentDirectory(null);
      setFaceCrops({});
      setFaceCropError(null);
    } catch {
      if (currentRequest === requestId.current) setError(true);
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  };

  useEffect(() => {
    const requestCounter = requestId;
    void load();
    return () => {
      requestCounter.current++;
    };
    // Route identity determines which person's photos are loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [personId]);

  const membership = useMemo<PersonPhotoMembership[]>(
    () =>
      details?.photoMembership ??
      group?.photoPaths.map((photoPath) => ({
        photoPath,
        filename: photoPath.split(/[/\\]/).pop() || photoPath,
        albumPath: getAlbumPath(photoPath),
        available: photos.some((photo) => photo.path === photoPath),
      })) ??
      [],
    [details, group, photos]
  );

  useEffect(() => {
    if (!details || typeof window.electronAPI.getPersonFaceCrop !== 'function')
      return;
    let cancelled = false;
    void Promise.all(
      details.faces.map(async (face) => {
        const cropPath = await window.electronAPI.getPersonFaceCrop(
          details.group.id,
          face.photoPath,
          face.box
        );
        return [
          `${face.photoPath}:${face.box.join(',')}`,
          cropPath,
        ] as const;
      })
    )
      .then((crops) => {
        if (cancelled) return;
        const availableCrops: Array<[string, string]> = [];
        for (const [key, cropPath] of crops) {
          if (cropPath) availableCrops.push([key, cropPath]);
        }
        setFaceCrops(Object.fromEntries(availableCrops));
      })
      .catch(() => {
        if (!cancelled) setFaceCropError('Some face crops could not be prepared.');
      });
    return () => {
      cancelled = true;
    };
  }, [details]);

  const title = group?.name.trim() || 'Unnamed person';
  const albums = useMemo<AlbumGroup[]>(() => {
    const byPath = new Map<string, { photos: Photo[]; missingCount: number }>();
    for (const item of membership) {
      const path = item.albumPath || getSavedAlbumPath(item.photoPath, albumRoots);
      const album = byPath.get(path) ?? { photos: [], missingCount: 0 };
      const photo = photos.find((candidate) => candidate.path === item.photoPath);
      if (photo) album.photos.push(photo);
      else album.missingCount++;
      byPath.set(path, album);
    }
    return Array.from(byPath, ([path, items]) => ({
      path,
      name: getAlbumName(path),
      ...items,
    })).sort((left, right) => left.name.localeCompare(right.name));
  }, [albumRoots, membership, photos]);

  const newestPhotoDate = useMemo(() => {
    const dates = photos
      .map((photo) => photo.metadata?.date)
      .filter(
        (date): date is Date =>
          date instanceof Date && !Number.isNaN(date.getTime())
      );
    const latest = dates.reduce(
      (current, date) => Math.max(current, date.getTime()),
      0
    );
    return latest ? new Date(latest) : null;
  }, [photos]);

  const visiblePhotos = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return photos
      .filter((photo) => {
        if (
          activeAlbum &&
          getSavedAlbumPath(photo.path, albumRoots) !== activeAlbum
        )
          return false;
        return (
          !normalizedQuery ||
          photo.filename.toLocaleLowerCase().includes(normalizedQuery)
        );
      })
      .sort((left, right) => {
        if (sortBy === 'name')
          return left.filename.localeCompare(right.filename);
        const leftTime =
          left.metadata?.date instanceof Date
            ? left.metadata.date.getTime()
            : 0;
        const rightTime =
          right.metadata?.date instanceof Date
            ? right.metadata.date.getTime()
            : 0;
        return sortBy === 'recent'
          ? rightTime - leftTime
          : leftTime - rightTime;
      });
  }, [activeAlbum, albumRoots, photos, query, sortBy]);

  const openPhoto = (photo: Photo) => {
    navigate(`/detail/${encodePhotoId(photo.id)}`, {
      state: {
        returnTo: { pathname: `/people/${personId}`, scrollTop: 0 },
        photoIds: visiblePhotos.map((item) => item.id),
      },
    });
  };

  const saveName = async () => {
    if (!group || busy) return;
    const cleaned = nameDraft.trim();
    const duplicate = cleaned
      ? groups.find(
          (item) =>
            item.id !== group.id &&
            item.name.trim().toLocaleLowerCase() === cleaned.toLocaleLowerCase()
        )
      : undefined;
    if (duplicate) {
      setMergePromptType('duplicate');
      setMergeTarget(duplicate);
      setActionError(null);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const updated = await window.electronAPI.renamePerson(group.id, cleaned);
      setGroups(updated);
      setGroup(updated.find((item) => item.id === group.id) ?? null);
      setEditingName(false);
      setNotice('Person name saved.');
    } catch {
      setActionError(
        'The name could not be saved. Your draft is preserved; try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const mergePeople = async (target: PersonGroup) => {
    if (!group || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const updated =
        mergePromptType === 'suggestion'
          ? await window.electronAPI.confirmPersonMatch(group.id, target.id)
          : await window.electronAPI.mergePeople(group.id, target.id);
      setGroups(updated);
      setMergeTarget(null);
      setMergePickerOpen(false);
      setNotice(
        mergePromptType === 'suggestion'
          ? `Match confirmed and merged into ${target.name}. The original photo files are unchanged.`
          : `Merged into ${target.name}. The original photo files are unchanged.`
      );
      navigate(`/people/${encodeURIComponent(target.id)}`, { replace: true });
    } catch {
      setActionError(
        'Could not merge these people. Both groups and their photos are unchanged; try again.'
      );
    } finally {
      setBusy(false);
    }
  };

  const removePerson = async () => {
    if (!group || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      await window.electronAPI.forgetPerson(group.id);
      navigate('/people', { replace: true });
    } catch {
      setActionError(
        'Could not remove this person. The group and original photos are unchanged; try again.'
      );
      setBusy(false);
      setRemovePrompt(false);
    }
  };

  const savePersonCover = async () => {
    if (!group || !selectedCoverPath || coverSaving) return;
    setCoverSaving(true);
    setCoverError(null);
    try {
      const updatedGroups = await window.electronAPI.setPersonCover(
        group.id,
        selectedCoverPath
      );
      setGroups(updatedGroups);
      setGroup(updatedGroups.find((item) => item.id === group.id) ?? group);
      setCoverPickerOpen(false);
      setNotice('Person thumbnail updated.');
    } catch {
      setCoverError(
        'The thumbnail could not be saved. Your current thumbnail is unchanged; try again.'
      );
    } finally {
      setCoverSaving(false);
    }
  };

  const toggleFavorite = async () => {
    if (!group || favoriteSaving) return;
    setFavoriteSaving(true);
    setActionError(null);
    try {
      const updated = await window.electronAPI.setPersonFavorite(
        group.id,
        !group.favorite
      );
      const nextGroup = updated.find((item) => item.id === group.id);
      if (nextGroup) setGroup(nextGroup);
      setGroups(updated);
      setNotice(nextGroup?.favorite ? 'Added to favorites.' : 'Removed from favorites.');
    } catch {
      setActionError(
        'Favorite status could not be saved. Your current status is unchanged; try again.'
      );
    } finally {
      setFavoriteSaving(false);
    }
  };

  const toggleReviewStatus = async () => {
    if (!group || reviewSaving) return;
    setReviewSaving(true);
    setActionError(null);
    const nextStatus =
      group.reviewStatus === 'reviewed' ? 'unreviewed' : 'reviewed';
    try {
      const updated = await window.electronAPI.setPersonReviewStatus(
        group.id,
        nextStatus
      );
      const nextGroup = updated.find((item) => item.id === group.id);
      if (nextGroup) setGroup(nextGroup);
      setGroups(updated);
      setDetails((current) =>
        current && nextGroup ? { ...current, group: nextGroup } : current
      );
      setNotice(nextStatus === 'reviewed' ? 'Person marked as reviewed.' : 'Person returned to review.');
    } catch {
      setActionError(
        'Review status could not be saved. Your current status is unchanged; try again.'
      );
    } finally {
      setReviewSaving(false);
    }
  };

  const cover =
    photos.find((photo) => photo.path === group?.coverPhotoPath) ?? photos[0];
  const dialogTarget = mergeTarget;
  const dialogOpen = Boolean(
    dialogTarget || mergePickerOpen || removePrompt || coverPickerOpen
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!dialogOpen && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    }
  }, [dialogOpen]);

  const handleTabKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    currentTab: 'photos' | 'info'
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const nextTab = currentTab === 'photos' ? 'info' : 'photos';
    setTab(nextTab);
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-person-tab="${nextTab}"]`)
      ?.focus();
  };

  return (
    <div className="person-detail-page">
      <main className="person-detail-content">
        <div className="person-detail-topline">
          <div className="person-detail-breadcrumb">
            <button
              type="button"
              onClick={() => navigate('/people')}
              aria-label="Back to People"
            >
              <ArrowLeft aria-hidden="true" />
            </button>
            <button type="button" onClick={() => navigate('/people')}>
              People
            </button>
            <ChevronRight aria-hidden="true" />
            <span>{title}</span>
          </div>
          {scanStatus && (
            <div className="person-scan-status">
              {scanStatus.failed > 0 ? (
                <>
                  <span
                    className="person-scan-dot is-warning"
                    aria-hidden="true"
                  />
                  <span>
                    {scanStatus.failed}{' '}
                    {scanStatus.failed === 1 ? 'photo needs' : 'photos need'}{' '}
                    attention
                  </span>
                  <Button size="sm" onClick={() => navigate('/people')}>
                    Review scan
                  </Button>
                </>
              ) : scanStatus.total > 0 &&
                scanStatus.checked === scanStatus.total ? (
                <>
                  <CheckCircle2 aria-hidden="true" /> <span>Scan complete</span>
                </>
              ) : scanStatus.total === 0 ? (
                <>
                  <span>No indexed photos to scan</span>
                </>
              ) : (
                <>
                  <span className="person-scan-dot" aria-hidden="true" />
                  <span>
                    {scanStatus.total - scanStatus.checked} photos not checked
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => navigate('/people')}
                  >
                    Open People
                  </Button>
                </>
              )}
            </div>
          )}
        </div>

        {loading ? (
          <Card
            variant="custom-glass"
            padding="p-6"
            shadow="none"
            rounded="md"
            role="status"
          >
            Loading {title}&apos;s photos…
          </Card>
        ) : error ? (
          <Card
            variant="custom-glass"
            padding="p-6"
            shadow="none"
            rounded="md"
            role="alert"
          >
            <p>
              These photos could not be loaded. Your people data is unchanged.
            </p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={() => void load()}
            >
              Try again
            </Button>
          </Card>
        ) : !group ? (
          <Card variant="custom-glass" padding="p-6" shadow="none" rounded="md">
            <p>This person group is no longer available.</p>
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              onClick={() => navigate('/people')}
            >
              Back to People
            </Button>
          </Card>
        ) : (
          <>
            <section className="person-profile" aria-labelledby="person-title">
              <div className="person-profile-cover">
                {cover?.thumbnailPath ? (
                  <img
                    src={`atlas-photo://${encodeFilePath(cover.thumbnailPath)}`}
                    alt=""
                  />
                ) : cover ? (
                  <img
                    src={`atlas-photo://${encodeFilePath(cover.path)}`}
                    alt=""
                  />
                ) : (
                  <UsersRound aria-hidden="true" />
                )}
              </div>
              <div className="person-profile-copy">
                {editingName ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <label className="sr-only" htmlFor="person-detail-name">
                      Person name
                    </label>
                    <input
                      id="person-detail-name"
                      autoFocus
                      maxLength={60}
                      value={nameDraft}
                      onChange={(event) => setNameDraft(event.target.value)}
                    />
                    <div className="person-inline-actions">
                      <Button size="sm" disabled={busy}>
                        {busy ? 'Saving…' : 'Save name'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => {
                          setEditingName(false);
                          setNameDraft(group.name);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <h1 id="person-title">{title}</h1>
                    <p>
                      <Camera aria-hidden="true" /> {membership.length}{' '}
                      {membership.length === 1 ? 'photo' : 'photos'}{' '}
                      <span aria-hidden="true">·</span>{' '}
                      <Layers3 aria-hidden="true" /> Across {albums.length}{' '}
                      {albums.length === 1 ? 'album' : 'albums'}
                    </p>
                    {newestPhotoDate && (
                      <p>
                        <CalendarDays aria-hidden="true" /> Newest photo{' '}
                        {newestPhotoDate.toLocaleDateString()}
                        </p>
                      )}
                    <div className="mt-3 flex flex-wrap gap-2 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] px-2.5 py-1 text-[var(--text-secondary)]">
                        <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        {group.reviewStatus === 'reviewed'
                          ? 'Reviewed'
                          : 'Needs review'}
                      </span>
                      {group.favorite && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] px-2.5 py-1 text-[var(--color-primary)]">
                          <Heart className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                          Favorite
                        </span>
                      )}
                      {membership.length !== photos.length && (
                        <span className="inline-flex items-center rounded-full border border-[var(--border-default)] px-2.5 py-1 text-[var(--text-secondary)]">
                          {membership.length - photos.length} unavailable from saved libraries
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
              <div className="person-profile-actions">
                <Button
                  size="sm"
                  variant={group.favorite ? 'primary' : 'secondary'}
                  disabled={favoriteSaving}
                  aria-pressed={group.favorite}
                  onClick={() => void toggleFavorite()}
                >
                  <Heart
                    aria-hidden="true"
                    className={group.favorite ? 'fill-current' : undefined}
                  />{' '}
                  {favoriteSaving
                    ? 'Saving…'
                    : group.favorite
                      ? 'Favorited'
                      : 'Favorite'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={reviewSaving}
                  onClick={() => void toggleReviewStatus()}
                >
                  <ShieldCheck aria-hidden="true" />{' '}
                  {reviewSaving
                    ? 'Saving…'
                    : group.reviewStatus === 'reviewed'
                      ? 'Mark unreviewed'
                      : 'Mark reviewed'}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={membership.length === 0}
                  onClick={() => {
                    setSelectedCoverPath(
                      group.coverPhotoPath ?? cover?.path ?? null
                    );
                    setCoverError(null);
                    setCoverPickerOpen(true);
                  }}
                >
                  <Camera aria-hidden="true" /> Change thumbnail
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setNameDraft(group.name);
                    setEditingName(true);
                    setActionError(null);
                  }}
                >
                  <Pencil aria-hidden="true" /> Rename
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setMergePromptType('manual');
                    setMergePickerOpen(true);
                    setActionError(null);
                  }}
                >
                  <UsersRound aria-hidden="true" /> Merge
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setRemovePrompt(true)}
                >
                  <Trash2 aria-hidden="true" /> Remove from People
                </Button>
              </div>
            </section>

            {actionError &&
              !dialogTarget &&
              !mergePickerOpen &&
              !removePrompt && (
                <p role="alert" className="person-action-error">
                  {actionError}
                </p>
              )}
            {notice && (
              <p role="status" className="person-action-notice">
                {notice}
              </p>
            )}

            <div
              className="person-tabs"
              role="tablist"
              aria-label="Person details"
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'photos'}
                tabIndex={tab === 'photos' ? 0 : -1}
                data-person-tab="photos"
                onKeyDown={(event) => handleTabKeyDown(event, 'photos')}
                onClick={() => setTab('photos')}
              >
                <Camera aria-hidden="true" /> Photos
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'info'}
                tabIndex={tab === 'info' ? 0 : -1}
                data-person-tab="info"
                onKeyDown={(event) => handleTabKeyDown(event, 'info')}
                onClick={() => setTab('info')}
              >
                <Info aria-hidden="true" /> Info
              </button>
            </div>

            {tab === 'photos' ? (
              <div className="person-detail-layout">
                <section
                  className="person-photo-library"
                  role="tabpanel"
                  aria-label="Person photos"
                >
                  <div className="person-photo-controls">
                    <label className="person-photo-search">
                      <Search aria-hidden="true" />
                      <input
                        type="search"
                        aria-label={`Search ${title}'s photos`}
                        placeholder={`Search ${title}'s photos`}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query && (
                        <button
                          type="button"
                          aria-label="Clear search"
                          onClick={() => setQuery('')}
                        >
                          <X aria-hidden="true" />
                        </button>
                      )}
                    </label>
                    <div
                      className="person-photo-control-group"
                      role="group"
                      aria-label="Photo scope"
                    >
                      <button
                        type="button"
                        aria-pressed={!activeAlbum}
                        onClick={() => setActiveAlbum(null)}
                      >
                        All photos
                      </button>
                      {activeAlbum && (
                        <span className="person-filter-chip">
                          {getAlbumName(activeAlbum)}{' '}
                          <button
                            type="button"
                            aria-label="Clear album filter"
                            onClick={() => setActiveAlbum(null)}
                          >
                            <X aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                    <label className="sr-only" htmlFor="person-photo-sort">
                      Sort photos
                    </label>
                    <select
                      id="person-photo-sort"
                      value={sortBy}
                      onChange={(event) =>
                        setSortBy(event.target.value as typeof sortBy)
                      }
                    >
                      <option value="recent">Sort: Most recent</option>
                      <option value="oldest">Sort: Oldest</option>
                      <option value="name">Sort: Name</option>
                    </select>
                    <div
                      className="person-photo-control-group person-view-toggle"
                      role="group"
                      aria-label="Photo layout"
                    >
                      <button
                        type="button"
                        aria-label="Grid view"
                        aria-pressed={view === 'grid'}
                        onClick={() => setView('grid')}
                      >
                        <Grid2X2 aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="List view"
                        aria-pressed={view === 'list'}
                        onClick={() => setView('list')}
                      >
                        <List aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {visiblePhotos.length === 0 ? (
                    <div className="person-empty-photos" role="status">
                      <h2>
                        {query || activeAlbum
                          ? 'No photos match these filters'
                          : 'No photos available'}
                      </h2>
                      <p>
                        {query || activeAlbum
                          ? 'Clear the search or album filter to see this person’s photos.'
                          : 'The photos linked to this person may have been removed from your saved libraries.'}
                      </p>
                      {(query || activeAlbum) && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setQuery('');
                            setActiveAlbum(null);
                          }}
                        >
                          Show all photos
                        </Button>
                      )}
                    </div>
                  ) : view === 'grid' ? (
                    <PhotoGrid
                      photos={visiblePhotos}
                      onPhotoClick={openPhoto}
                      groupBy="none"
                    />
                  ) : (
                    <div className="person-photo-list">
                      {visiblePhotos.map((photo) => (
                        <div className="person-photo-list-row" key={photo.id}>
                          <PhotoCard photo={photo} onClick={openPhoto} />
                          <p>{photo.filename}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <aside className="person-detail-aside">
                  <section className="person-aside-panel">
                    <div className="person-aside-heading">
                      <h2>
                        <Layers3 aria-hidden="true" /> Albums ({albums.length})
                      </h2>
                      <button
                        type="button"
                        onClick={() => setActiveAlbum(null)}
                      >
                        View all <ChevronRight aria-hidden="true" />
                      </button>
                    </div>
                    {albums.length ? (
                      albums.map((album) => (
                        <button
                          className={`person-album-row ${activeAlbum === album.path ? 'is-active' : ''}`}
                          type="button"
                          key={album.path}
                          onClick={() => {
                            setActiveAlbum(album.path);
                            setQuery('');
                          }}
                        >
                          <span className="person-album-cover">
                            {album.photos[0]?.thumbnailPath ? (
                              <img
                                src={`atlas-photo://${encodeFilePath(album.photos[0].thumbnailPath!)}`}
                                alt=""
                              />
                            ) : (
                              <Layers3 aria-hidden="true" />
                            )}
                          </span>
                          <span className="person-album-copy">
                            <strong>{album.name}</strong>
                            <small>
                              {album.photos.length + album.missingCount}{' '}
                              {album.photos.length + album.missingCount === 1
                                ? 'photo'
                                : 'photos'}
                              {album.missingCount > 0
                                ? ` · ${album.missingCount} unavailable`
                                : ''}
                            </small>
                          </span>
                          <ChevronRight aria-hidden="true" />
                        </button>
                      ))
                    ) : (
                      <p className="person-aside-empty">
                        No album details available.
                      </p>
                    )}
                  </section>
                  <section className="person-aside-panel">
                    <div className="person-aside-heading">
                      <h2>
                        <Info aria-hidden="true" /> Stats
                      </h2>
                    </div>
                    <div className="person-stats">
                      <div>
                        <Camera aria-hidden="true" />
                        <strong>{membership.length}</strong>
                        <span>Photos</span>
                      </div>
                      <div>
                        <Layers3 aria-hidden="true" />
                        <strong>{albums.length}</strong>
                        <span>Albums</span>
                      </div>
                      <div>
                        <CalendarDays aria-hidden="true" />
                        <strong>
                          {
                            photos.filter(
                              (photo) => photo.metadata?.date instanceof Date
                            ).length
                          }
                        </strong>
                        <span>Dated</span>
                      </div>
                    </div>
                  </section>
                </aside>
              </div>
            ) : (
              <section
                className="person-info-panel"
                role="tabpanel"
                aria-label="Person information"
              >
                <h2>Person information</h2>
                <dl>
                  <div>
                    <dt>Name</dt>
                    <dd>{title}</dd>
                  </div>
                  <div>
                    <dt>Photos</dt>
                    <dd>{membership.length}</dd>
                  </div>
                  <div>
                    <dt>Albums</dt>
                    <dd>{albums.length}</dd>
                  </div>
                  <div>
                    <dt>Newest photo</dt>
                    <dd>
                      {newestPhotoDate?.toLocaleDateString() ??
                        'No date in photo metadata'}
                    </dd>
                  </div>
                  <div>
                    <dt>Review status</dt>
                    <dd>
                      {group.reviewStatus === 'reviewed'
                        ? `Reviewed${group.reviewedAt ? ` on ${new Date(group.reviewedAt).toLocaleDateString()}` : ''}`
                        : 'Needs review'}
                    </dd>
                  </div>
                </dl>
                {membership.some((item) => !item.available) && (
                  <p className="mt-4">
                    {membership.filter((item) => !item.available).length} stored{' '}
                    {membership.filter((item) => !item.available).length === 1
                      ? 'photo is'
                      : 'photos are'}{' '}
                    not currently available in your saved libraries. Membership is
                    kept until the source file is removed from the index.
                  </p>
                )}
                {details && details.faces.length > 0 && (
                  <section className="mt-6" aria-labelledby="face-evidence-title">
                    <h3 id="face-evidence-title" className="text-base font-semibold">
                      Face evidence
                    </h3>
                    <p className="mt-1 text-sm text-[var(--text-secondary)]">
                      Crops and similarity signals are generated from cached copies;
                      original photo files are never changed.
                    </p>
                    {faceCropError && (
                      <p role="alert" className="mt-2 text-sm text-[var(--color-warning)]">
                        {faceCropError}
                      </p>
                    )}
                    <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {details.faces.map((face) => {
                        const key = `${face.photoPath}:${face.box.join(',')}`;
                        const crop = faceCrops[key];
                        return (
                          <article
                            key={key}
                            className="overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)]"
                          >
                            <div className="aspect-square bg-[var(--bg-secondary)]">
                              {crop ? (
                                <img
                                  src={`atlas-photo://${encodeFilePath(crop)}`}
                                  alt={`Face crop from ${face.photoPath.split(/[/\\]/).pop() || face.photoPath}`}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full items-center justify-center text-xs text-[var(--text-tertiary)]">
                                  Loading crop…
                                </div>
                              )}
                            </div>
                            <div className="p-2 text-xs">
                              <p className="font-medium text-[var(--text-primary)]">
                                {face.matchConfidence === null
                                  ? 'Detected face'
                                  : `${Math.round(face.matchConfidence * 100)}% confidence`}
                              </p>
                              <p className="mt-1 text-[var(--text-secondary)]">
                                {face.matchExplanation}
                              </p>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                )}
                {details && (
                  <section className="mt-6" aria-labelledby="possible-matches-title">
                    <h3 id="possible-matches-title" className="text-base font-semibold">
                      Possible matches
                    </h3>
                    {details.possibleMatches.length ? (
                      <div className="mt-3 space-y-2">
                        {details.possibleMatches.map((suggestion) => {
                          const target = groups.find(
                            (item) => item.id === suggestion.personId
                          );
                          if (!target) return null;
                          return (
                            <div
                              key={suggestion.personId}
                              className="rounded-xl border border-[var(--border-default)] p-3"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <p className="font-medium">
                                    {suggestion.name.trim() || 'Unnamed person'}
                                  </p>
                                  <p className="mt-1 text-sm text-[var(--text-secondary)]">
                                    {Math.round(suggestion.confidence * 100)}% ·{' '}
                                    {suggestion.explanation}
                                  </p>
                                </div>
                                <Button
                                  size="sm"
                                  onClick={() => {
                                    setMergePromptType('suggestion');
                                    setMergeTarget(target);
                                    setActionError(null);
                                  }}
                                >
                                  Review match
                                </Button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-2 text-sm text-[var(--text-secondary)]">
                        No possible matches are suggested from the available face evidence.
                      </p>
                    )}
                  </section>
                )}
                {details && details.lastSeen.length > 0 && (
                  <section className="mt-6" aria-labelledby="last-seen-title">
                    <h3 id="last-seen-title" className="text-base font-semibold">
                      Last seen history
                    </h3>
                    <ul className="mt-2 space-y-2 text-sm">
                      {details.lastSeen.slice(0, 8).map((entry) => (
                        <li key={`${entry.photoPath}:${entry.seenAt}`} className="flex items-center gap-2 text-[var(--text-secondary)]">
                          <Clock3 className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="truncate">{entry.photoPath.split(/[/\\]/).pop() || entry.photoPath}</span>
                          <time className="ml-auto shrink-0" dateTime={entry.seenAt}>
                            {new Date(entry.seenAt).toLocaleDateString()}
                          </time>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                <p>
                  People groups and face data are stored on this device.
                  Removing this person does not delete the original photos.
                </p>
              </section>
            )}
          </>
        )}
      </main>

      <dialog
        ref={dialogRef}
        className="person-confirm-dialog"
        role={coverPickerOpen ? 'dialog' : 'alertdialog'}
        aria-labelledby="person-dialog-title"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy && !coverSaving) {
            setMergeTarget(null);
            setMergePickerOpen(false);
            setRemovePrompt(false);
            setCoverPickerOpen(false);
          }
        }}
      >
        {dialogOpen && (
          <>
            {coverPickerOpen ? (
              <>
                <h2 id="person-dialog-title">Choose a person thumbnail</h2>
                <p>
                  Choose a photo to represent {title}. This changes the People
                  thumbnail only; your original photo stays untouched.
                </p>
                {coverError && (
                  <p role="alert" className="person-action-error">
                    {coverError}
                  </p>
                )}
                {photos.length > 0 ? (
                  <div className="person-cover-picker-grid">
                    <PhotoGrid
                      photos={photos}
                      groupBy="none"
                      selectionMode
                      selectedPhotoIds={photos
                        .filter((photo) => photo.path === selectedCoverPath)
                        .map((photo) => photo.id)}
                      onToggleSelect={(photo) => {
                        if (coverSaving) return;
                        setSelectedCoverPath((current) =>
                          current === photo.path ? null : photo.path
                        );
                      }}
                    />
                  </div>
                ) : (
                  <p className="person-aside-empty">
                    There are no available photos to choose from.
                  </p>
                )}
                <div className="person-dialog-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    autoFocus
                    disabled={coverSaving}
                    onClick={() => setCoverPickerOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={!selectedCoverPath || coverSaving}
                    onClick={() => void savePersonCover()}
                  >
                    {coverSaving ? 'Saving thumbnail…' : 'Use as thumbnail'}
                  </Button>
                </div>
              </>
            ) : dialogTarget ? (
              <>
                <h2 id="person-dialog-title">
                  {mergePromptType === 'duplicate'
                    ? 'This person already exists'
                    : mergePromptType === 'suggestion'
                      ? 'Review possible match'
                      : 'Merge these people?'}
                </h2>
                <p>
                  {mergePromptType === 'suggestion' ? (
                    <>
                      The face evidence suggests this may be the same person as{' '}
                      <strong>{dialogTarget.name || 'Unnamed person'}</strong>.
                      Confirming will merge this group’s {membership.length}{' '}
                      {membership.length === 1 ? 'photo' : 'photos'} with the other
                      group and mark the result reviewed.
                    </>
                  ) : mergePromptType === 'duplicate' ? (
                    <>
                      <strong>{dialogTarget.name}</strong> already has this name
                      and {dialogTarget.photoPaths.length}{' '}
                      {dialogTarget.photoPaths.length === 1
                        ? 'photo'
                        : 'photos'}
                      . Merge this group’s {membership.length}{' '}
                      {membership.length === 1 ? 'photo' : 'photos'} into that
                      person?
                    </>
                  ) : (
                    <>
                      Merge this group’s {membership.length}{' '}
                      {membership.length === 1 ? 'photo' : 'photos'} into{' '}
                      <strong>{dialogTarget.name || 'Unnamed person'}</strong>,
                      which has {dialogTarget.photoPaths.length}{' '}
                      {dialogTarget.photoPaths.length === 1
                        ? 'photo'
                        : 'photos'}
                      ?
                    </>
                  )}{' '}
                  The groups will become one; original photo files stay
                  unchanged.
                </p>
                {actionError && (
                  <p role="alert" className="person-action-error">
                    {actionError}
                  </p>
                )}
                <div className="person-dialog-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    autoFocus
                    disabled={busy}
                    onClick={() => setMergeTarget(null)}
                  >
                    Keep separate
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void mergePeople(dialogTarget)}
                  >
                    {busy
                      ? 'Merging…'
                      : mergePromptType === 'suggestion'
                        ? 'Confirm and merge'
                        : 'Merge people'}
                  </Button>
                </div>
              </>
            ) : mergePickerOpen ? (
              <>
                <h2 id="person-dialog-title">Merge with another person</h2>
                <p>
                  Choose the group to keep. This combines face records and photo
                  membership; original files stay unchanged.
                </p>
                <div className="person-merge-options">
                  {groups
                    .filter((item) => item.id !== group?.id)
                    .map((item) => (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => {
                          setMergePickerOpen(false);
                          setMergePromptType('manual');
                          setMergeTarget(item);
                        }}
                      >
                        <span>{item.name.trim() || 'Unnamed person'}</span>
                        <small>
                          {item.photoPaths.length}{' '}
                          {item.photoPaths.length === 1 ? 'photo' : 'photos'}
                        </small>
                        <ChevronRight aria-hidden="true" />
                      </button>
                    ))}
                </div>
                {groups.filter((item) => item.id !== group?.id).length ===
                  0 && (
                  <p className="person-aside-empty">
                    There are no other people to merge with yet.
                  </p>
                )}
                {actionError && (
                  <p role="alert" className="person-action-error">
                    {actionError}
                  </p>
                )}
                <div className="person-dialog-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    autoFocus
                    onClick={() => setMergePickerOpen(false)}
                  >
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <h2 id="person-dialog-title">Remove {title} from People?</h2>
                <p>
                  This removes the saved face group and its name. Your original
                  photos remain unchanged, and a future full rescan may find
                  this person again.
                </p>
                {actionError && (
                  <p role="alert" className="person-action-error">
                    {actionError}
                  </p>
                )}
                <div className="person-dialog-actions">
                  <Button
                    size="sm"
                    variant="secondary"
                    autoFocus
                    disabled={busy}
                    onClick={() => setRemovePrompt(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => void removePerson()}
                  >
                    {busy ? 'Removing…' : 'Remove from People'}
                  </Button>
                </div>
              </>
            )}
          </>
        )}
      </dialog>
    </div>
  );
};

export default PersonPhotosView;
