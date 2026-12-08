import { useEffect, useState } from 'react';
import { Routes, Route, useLocation } from 'react-router-dom';
import { useThemeStore } from './stores/themeStore';
import WelcomeScreen from './views/WelcomeScreen';
import AlbumsView from './views/AlbumsView';
import GalleryView from './views/GalleryView';
import DetailView from './views/DetailView';
import MapViewPage from './views/MapView';
import SettingsView from './views/SettingsView';
import PeopleView from './views/PeopleView';
import PersonPhotosView from './views/PersonPhotosView';
import { AppChrome } from './components/layout';

/**
 * Root application component
 * Handles routing between different views and theme management
 */
const App = () => {
  const { theme } = useThemeStore();
  const location = useLocation();
  const [hasAlbums, setHasAlbums] = useState<boolean | null>(null);

  // Apply theme to document on mount and theme change
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Check if albums exist on mount
  useEffect(() => {
    const checkAlbums = async () => {
      try {
        if (window.electronAPI) {
          const recentDirs = await window.electronAPI.getRecentDirectories();
          setHasAlbums(recentDirs.length > 0);
        } else {
          setHasAlbums(false);
        }
      } catch (error) {
        console.error('Error checking albums:', error);
        setHasAlbums(false);
      }
    };

    checkAlbums();
  }, []);

  // Show loading state while checking albums
  if (hasAlbums === null) {
    return (
      <div className="min-h-screen bg-[var(--bg-primary)] flex items-center justify-center">
        <div className="text-neutral-400">Loading...</div>
      </div>
    );
  }

  const showSidebar =
    ['/albums', '/gallery', '/settings', '/people'].includes(
      location.pathname
    ) ||
    location.pathname.startsWith('/people/') ||
    (location.pathname === '/' && hasAlbums);
  const integratedToolbar =
    ['/albums', '/gallery', '/map', '/people'].includes(location.pathname) ||
    location.pathname.startsWith('/people/') ||
    location.pathname.startsWith('/detail/') ||
    (location.pathname === '/' && hasAlbums);

  return (
    <div className="app-root min-h-screen transition-colors duration-300">
      <AppChrome
        showSidebar={showSidebar}
        integratedToolbar={integratedToolbar}
      />
      <main
        className={`desktop-route-content ${showSidebar ? 'desktop-route-content-with-sidebar' : ''}`}
      >
        <Routes>
          <Route
            path="/"
            element={hasAlbums ? <AlbumsView /> : <WelcomeScreen />}
          />
          <Route path="/albums" element={<AlbumsView />} />
          <Route path="/gallery" element={<GalleryView />} />
          <Route path="/detail/:photoId" element={<DetailView />} />
          <Route path="/map" element={<MapViewPage />} />
          <Route path="/settings" element={<SettingsView />} />
          <Route path="/people" element={<PeopleView />} />
          <Route path="/people/:personId" element={<PersonPhotosView />} />
        </Routes>
      </main>
    </div>
  );
};

export default App;
