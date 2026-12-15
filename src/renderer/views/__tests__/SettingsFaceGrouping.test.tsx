import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SettingsView from '../SettingsView';

beforeEach(() => {
  vi.clearAllMocks();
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
  window.electronAPI.getFaceGroupingEnabled = vi.fn(async () => true);
  window.electronAPI.setFaceGroupingEnabled = vi.fn(async (enabled) => enabled);
  window.electronAPI.getRecentDirectories = vi.fn(async () => []);
});

describe('Settings face grouping preference', () => {
  const LocationProbe = () => {
    const location = useLocation();
    return (
      <output data-testid="location">
        {location.pathname}
        {location.search}
      </output>
    );
  };

  it('shows face grouping enabled by default and offers privacy controls', async () => {
    render(
      <MemoryRouter>
        <SettingsView />
      </MemoryRouter>
    );

    const preference = await screen.findByRole('checkbox', {
      name: 'Group similar faces in your library',
    });
    expect(preference).toBeChecked();
    expect(window.electronAPI.setFaceGroupingEnabled).not.toHaveBeenCalled();

    fireEvent.click(preference);

    await waitFor(() => expect(preference).not.toBeChecked());
    expect(window.electronAPI.setFaceGroupingEnabled).toHaveBeenCalledWith(
      false
    );
    expect(
      screen.getByText(/Turning this off deletes locally stored face groups/)
    ).toBeInTheDocument();
  });

  it('returns to the active collection route after settings changes', async () => {
    render(
      <MemoryRouter
        initialEntries={[
          {
            pathname: '/settings',
            state: { from: '/gallery?view=all' },
          },
        ]}
      >
        <SettingsView />
        <LocationProbe />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Back to gallery' }));

    expect(screen.getByTestId('location').textContent).toBe(
      '/gallery?view=all'
    );
  });
});
