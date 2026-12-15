import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AboutShopMap } from '../components/AboutShopMap';

const originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalGeolocation = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions');

describe('AboutShopMap directions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const [target, key, descriptor] of [
      [window, 'isSecureContext', originalSecureContext],
      [navigator, 'geolocation', originalGeolocation],
      [navigator, 'permissions', originalPermissions],
    ] as const) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  });

  it('renders the shop as a responsive tile map before directions are requested', () => {
    const { container } = render(<AboutShopMap />);

    expect(screen.queryByTitle(/Map showing the RJ Print HUB shop/i)).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: /Map showing RJ Print HUB/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom in on route map' })).toBeInTheDocument();
    expect(container.querySelector('img[src^="https://tile.openstreetmap.org/"]')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /OpenStreetMap contributors/i })).toBeInTheDocument();
  });

  it('checks browser permission support and offers retry/manual directions when location is denied', async () => {
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
    const getCurrentPosition = vi.fn((_success: PositionCallback, error: PositionErrorCallback) => {
      error({ code: 1, message: 'denied', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
    });
    const query = vi.fn().mockResolvedValue({ state: 'denied' });
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query } });

    render(<AboutShopMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Show directions' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Location permission is blocked/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enter a starting place instead' })).toBeInTheDocument();
    expect(await screen.findByText('Location permission: denied.')).toBeInTheDocument();
    expect(query).toHaveBeenCalledWith({ name: 'geolocation' });
    expect(getCurrentPosition).toHaveBeenCalledTimes(1);
  });

  it('searches a manually entered place and renders an in-page route', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ place_id: 10, display_name: 'Mawab, Davao de Oro, Philippines', lat: '7.46', lon: '125.96' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          code: 'Ok',
          routes: [{
            distance: 2500,
            duration: 600,
            geometry: { coordinates: [[125.96, 7.46], [125.966, 7.468]] },
            legs: [{ steps: [{ distance: 2500, maneuver: { type: 'depart' } }] }],
          }],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    render(<AboutShopMap />);
    fireEvent.click(screen.getByRole('button', { name: 'Enter starting location' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Starting place or address' }), {
      target: { value: 'Mawab, Davao de Oro' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search places' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Mawab, Davao de Oro, Philippines' }));

    expect(await screen.findByText(/Starting from: Mawab, Davao de Oro, Philippines/)).toBeInTheDocument();
    expect(screen.getAllByText('2.5 km').length).toBeGreaterThan(0);
    expect(screen.getByText('10 min drive')).toBeInTheDocument();
    const routeMap = screen.getByRole('group', { name: /from Mawab, Davao de Oro, Philippines/i });
    expect(routeMap.querySelector('[class*="bg-[#2563eb]"]')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('nominatim.openstreetmap.org/search');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ referrerPolicy: 'origin' });
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('router.project-osrm.org/route/v1/driving');
  });
});
