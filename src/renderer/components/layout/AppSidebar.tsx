import logoImg from '../../assets/logo.png';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useMotionNavigate } from '../../hooks/useMotionNavigate';
import { usePhotoStore } from '../../stores/photoStore';
import {
  RECENT_DIRECTORIES_CHANGED_EVENT,
  scanDirectory,
} from '../../services/api';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  House,
  Images,
  Settings2,
  UsersRound,
} from 'lucide-react';

/** Attached top-level navigation, intentionally limited to Library and Albums. */
const AppSidebar = () => {
  const navigate = useMotionNavigate();
  const location = useLocation();
  const {
    currentDirectory,
    setPhotos,
    setCurrentDirectory,
    setLoading,
    setLoadingProgress,
    setError,
  } = usePhotoStore();
  const [isAlbumsExpanded, setIsAlbumsExpanded] = useState(true);
  const albumScanRequest = useRef(0);
  const [albumPaths, setAlbumPaths] = useState<string[]>(() => {
    try {
      const cached = localStorage.getItem('photomap-sidebar-albums');
      return cached ? (JSON.parse(cached) as string[]) : [];
    } catch {
      return [];
    }
  });
  const isAllPhotos =
    new URLSearchParams(location.search).get('view') === 'all';
  const isLibrary = location.pathname === '/gallery' && isAllPhotos;
  const isAlbums =
    location.pathname === '/albums' ||
    location.pathname === '/' ||
    (location.pathname === '/gallery' && !isAllPhotos);

  useEffect(() => {
    const loadAlbumPaths = async () => {
      if (!window.electronAPI) return;
      try {
        const paths = await window.electronAPI.getRecentDirectories();
        setAlbumPaths(paths);
        localStorage.setItem('photomap-sidebar-albums', JSON.stringify(paths));
      } catch (error) {
        console.error('Unable to load sidebar albums:', error);
      }
    };
    const handleRecentDirectoriesChanged = () => {
      void loadAlbumPaths();
    };

    void loadAlbumPaths();
    window.addEventListener(
      RECENT_DIRECTORIES_CHANGED_EVENT,
      handleRecentDirectoriesChanged
    );

    return () => {
      window.removeEventListener(
        RECENT_DIRECTORIES_CHANGED_EVENT,
        handleRecentDirectoriesChanged
      );
    };
  }, [location.pathname]);

  const handleAlbumSelect = async (path: string) => {
    const requestId = ++albumScanRequest.current;
    const isCurrentRequest = () => requestId === albumScanRequest.current;

    navigate('/gallery');
    setLoading(true);
    setError(null);
    if (currentDirectory !== path) setPhotos([]);
    setCurrentDirectory(path);
    setLoadingProgress({ stage: 'scanning', current: 0, total: 0 });
    try {
      const result = await scanDirectory(path);
      if (isCurrentRequest()) {
        if (result.error) setError(result.error);
        else {
          setPhotos(result.photos);
          setAlbumPaths((prev) =>
            prev.includes(path) ? prev : [path, ...prev]
          );
        }
      }
    } catch (error) {
      if (isCurrentRequest()) {
        setError(
          error instanceof Error ? error.message : 'Unable to load album'
        );
      }
    } finally {
      if (isCurrentRequest()) {
        setLoading(false);
        setLoadingProgress(null);
      }
    }
  };

  const handleAlbumsHome = () => {
    setIsAlbumsExpanded(true);
    navigate('/albums');
  };

  const handleSettings = () => {
    if (location.pathname === '/settings') return;

    navigate('/settings', {
      state: { from: `${location.pathname}${location.search}` },
    });
  };

  return (
    <aside className="desktop-sidebar" aria-label="Primary navigation">
      <div className="desktop-sidebar-brand">
        <img src={logoImg} className="desktop-sidebar-logo" alt="" />
        <div>
          <p className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--photos-primary-text)]">
            Atlas Photo
          </p>
          <p className="mt-0.5 text-[12px] text-[var(--photos-secondary-text)]">
            Your local library
          </p>
        </div>
      </div>

      <nav className="space-y-1 px-2">
        <button
          onClick={() => navigate('/gallery?view=all')}
          className={`desktop-sidebar-item ${isLibrary ? 'desktop-sidebar-item-active' : ''}`}
        >
          <Images className="h-4 w-4" />
          <span>Library</span>
        </button>
        <button
          onClick={() => navigate('/people')}
          className={`desktop-sidebar-item ${location.pathname === '/people' || location.pathname.startsWith('/people/') ? 'desktop-sidebar-item-active' : ''}`}
          aria-current={
            location.pathname === '/people' ||
            location.pathname.startsWith('/people/')
              ? 'page'
              : undefined
          }
        >
          <UsersRound className="h-4 w-4" />
          <span>People</span>
        </button>
        <div className="desktop-sidebar-albums">
          <div
            className={`desktop-sidebar-albums-row ${
              isAlbums ? 'desktop-sidebar-albums-row-active' : ''
            }`}
          >
            <button
              onClick={handleAlbumsHome}
              className="desktop-sidebar-item flex-1"
            >
              <FolderOpen className="h-4 w-4" />
              Albums
            </button>
            <button
              onClick={() => setIsAlbumsExpanded((expanded) => !expanded)}
              className="desktop-sidebar-expand-button"
              aria-label={
                isAlbumsExpanded ? 'Collapse albums' : 'Expand albums'
              }
              aria-expanded={isAlbumsExpanded}
            >
              {isAlbumsExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
          {isAlbumsExpanded && (
            <div className="desktop-sidebar-tree" aria-label="Saved albums">
              <button
                onClick={handleAlbumsHome}
                className={`desktop-sidebar-tree-item ${
                  location.pathname === '/albums' || location.pathname === '/'
                    ? 'desktop-sidebar-tree-item-active'
                    : ''
                }`}
                aria-current={isAlbums ? 'page' : undefined}
              >
                <House className="h-3.5 w-3.5" />
                <span>All Albums</span>
              </button>
              {[...albumPaths]
                .sort((a, b) => {
                  const nameA = a.split(/[/\\]/).filter(Boolean).pop() || a;
                  const nameB = b.split(/[/\\]/).filter(Boolean).pop() || b;
                  return nameA.localeCompare(nameB);
                })
                .map((path) => {
                  const name =
                    path.split(/[/\\]/).filter(Boolean).pop() || path;
                  const isCurrentAlbum =
                    location.pathname === '/gallery' &&
                    !isAllPhotos &&
                    currentDirectory === path;
                  return (
                    <button
                      key={path}
                      onClick={() => void handleAlbumSelect(path)}
                      className={`desktop-sidebar-tree-item ${isCurrentAlbum ? 'desktop-sidebar-tree-item-active' : ''}`}
                      aria-current={isCurrentAlbum ? 'page' : undefined}
                      title={path}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                      <span>{name}</span>
                    </button>
                  );
                })}
            </div>
          )}
        </div>
      </nav>

      <div className="desktop-sidebar-footer relative">
        <button
          onClick={handleSettings}
          className="desktop-sidebar-item w-full"
          aria-current={location.pathname === '/settings' ? 'page' : undefined}
        >
          <Settings2 className="h-4 w-4" />
          <span>Settings</span>
        </button>
      </div>
    </aside>
  );
};

export default AppSidebar;
