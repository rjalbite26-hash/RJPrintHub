import { useEffect, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle, Search } from 'lucide-react';
import { DuotoneMapPinIcon } from './DuotoneIcons';
import { useLanguage } from '../context/LanguageContext';
import { SHOP_DELIVERY_ORIGIN, SHOP_LOCATION } from '../data/services';
import { ShopRouteMap, type RouteCoordinate } from './ShopRouteMap';

interface OsrmStep {
  distance: number;
  name?: string;
  maneuver: { type: string; modifier?: string; exit?: number };
}

interface DirectionsRoute {
  distance: number;
  duration: number;
  coordinates: RouteCoordinate[];
  steps: OsrmStep[];
  start: RouteCoordinate;
  startLabel: string;
  destination: RouteCoordinate;
}

interface OsrmResponse {
  code: string;
  routes?: Array<{
    distance: number;
    duration: number;
    geometry?: { coordinates?: number[][] };
    legs?: Array<{ steps?: OsrmStep[] }>;
  }>;
}

interface PlaceResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
}

let nominatimQueue: Promise<void> = Promise.resolve();
let nextNominatimRequestAt = 0;

function formatDistance(meters: number) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.round(meters)} m`;
}

function instructionForStep(step: OsrmStep) {
  const road = step.name ? ` onto ${step.name}` : '';
  const modifier = step.maneuver.modifier ? ` ${step.maneuver.modifier}` : '';
  switch (step.maneuver.type) {
    case 'depart': return 'Start';
    case 'arrive': return 'Arrive at RJ Print HUB';
    case 'turn': return `Turn${modifier}${road}`;
    case 'continue':
    case 'new name': return `Continue${step.name ? ` on ${step.name}` : ''}`;
    case 'merge': return `Merge${modifier}${road}`;
    case 'roundabout':
    case 'rotary': return `At the roundabout, take exit ${step.maneuver.exit ?? ''}${road}`.trim();
    case 'fork': return `Keep${modifier}${road}`;
    case 'end of road': return `At the end of the road, turn${modifier}${road}`;
    default: return `${step.maneuver.type}${modifier}${road}`.trim();
  }
}

function searchPlaces(query: string, signal: AbortSignal): Promise<PlaceResult[]> {
  const request = nominatimQueue.then(async () => {
    const wait = Math.max(0, nextNominatimRequestAt - Date.now());
    if (wait) await new Promise<void>((resolve) => window.setTimeout(resolve, wait));
    if (signal.aborted) throw new DOMException('Search cancelled', 'AbortError');
    nextNominatimRequestAt = Date.now() + 1100;

    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      format: 'jsonv2',
      limit: '5',
      addressdetails: '0',
      countrycodes: 'ph',
      q: query,
    }).toString();
    const requestController = new AbortController();
    const abortFromCaller = () => requestController.abort();
    signal.addEventListener('abort', abortFromCaller, { once: true });
    if (signal.aborted) abortFromCaller();
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      requestController.abort();
    }, 12_000);
    try {
      const response = await fetch(url, {
        signal: requestController.signal,
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        // The OSM public service requires an identifying referrer; never send the full page URL.
        referrerPolicy: 'origin',
      });
      if (!response.ok) throw new Error('Place search is temporarily unavailable. Please try again.');
      const places = await response.json() as PlaceResult[];
      return places.filter((place) => Number.isFinite(Number(place.lat)) && Number.isFinite(Number(place.lon)));
    } catch (error) {
      if (timedOut) throw new Error('Place search timed out. Please retry.');
      throw error;
    } finally {
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', abortFromCaller);
    }
  });
  nominatimQueue = request.then(() => undefined, () => undefined);
  return request;
}

function locationErrorMessage(error: unknown, t: (text: string) => string) {
  const code = (error as GeolocationPositionError | undefined)?.code;
  const name = (error as Error | undefined)?.name;
  if (code === 1 || name === 'NotAllowedError') {
    return t('Location permission is blocked. Enable Location for this site in your browser or device settings, then retry.');
  }
  if (code === 2) return t('Your location is unavailable. Check that Location Services are on, then retry or enter a starting place below.');
  if (code === 3) return t('Location lookup timed out. Move to a place with a clearer GPS signal and retry.');
  return t('We could not get your location. Retry or enter a starting place below.');
}

export function AboutShopMap() {
  const { t } = useLanguage();
  const { latitude, longitude } = SHOP_DELIVERY_ORIGIN;
  const destination: RouteCoordinate = [longitude, latitude];
  const bounds = [longitude - 0.018, latitude - 0.009, longitude + 0.018, latitude + 0.009].join(',');
  const mapUrl = `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bounds)}&layer=mapnik`;
  const [route, setRoute] = useState<DirectionsRoute | null>(null);
  const [loadingDirections, setLoadingDirections] = useState(false);
  const [directionsError, setDirectionsError] = useState('');
  const [locationRecoveryNeeded, setLocationRecoveryNeeded] = useState(false);
  const [locationPermission, setLocationPermission] = useState<PermissionState | null>(null);
  const [showManualSearch, setShowManualSearch] = useState(false);
  const [placeQuery, setPlaceQuery] = useState('');
  const [places, setPlaces] = useState<PlaceResult[]>([]);
  const [placeSearchError, setPlaceSearchError] = useState('');
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [lastStart, setLastStart] = useState<{ point: RouteCoordinate; label: string } | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const routeAbort = useRef<AbortController | null>(null);

  useEffect(() => () => {
    searchAbort.current?.abort();
    routeAbort.current?.abort();
    routeAbort.current = null;
  }, []);

  async function calculateRoute(start: RouteCoordinate, startLabel: string) {
    routeAbort.current?.abort();
    const controller = new AbortController();
    routeAbort.current = controller;
    setLoadingDirections(true);
    setDirectionsError('');
    setLocationRecoveryNeeded(false);
    setRoute(null);
    setLastStart({ point: start, label: startLabel });
    const timeout = window.setTimeout(() => controller.abort(), 25_000);
    try {
      const url = `https://router.project-osrm.org/route/v1/driving/${start[0]},${start[1]};${destination[0]},${destination[1]}?overview=full&geometries=geojson&steps=true`;
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(t('The routing service is temporarily unavailable. Please retry.'));
      const data = await response.json() as OsrmResponse;
      const selectedRoute = data.routes?.[0];
      const coordinates = selectedRoute?.geometry?.coordinates?.filter((point): point is RouteCoordinate =>
        Array.isArray(point) && typeof point[0] === 'number' && typeof point[1] === 'number',
      );
      if (data.code !== 'Ok' || !selectedRoute || !coordinates || coordinates.length < 2) {
        throw new Error(t('No driving route was found between this starting place and the shop. Try another place.'));
      }
      setRoute({
        distance: selectedRoute.distance,
        duration: selectedRoute.duration,
        coordinates,
        steps: selectedRoute.legs?.flatMap((leg) => leg.steps ?? []) ?? [],
        start,
        startLabel,
        destination,
      });
    } catch (error) {
      if (routeAbort.current !== controller) return;
      if (controller.signal.aborted) {
        setDirectionsError(t('Route lookup timed out. Check your connection and retry.'));
      } else if (error instanceof Error && error.message) {
        setDirectionsError(t(error.message));
      } else {
        setDirectionsError(t('Could not calculate directions. Check your connection and retry.'));
      }
    } finally {
      window.clearTimeout(timeout);
      if (routeAbort.current === controller) {
        routeAbort.current = null;
        setLoadingDirections(false);
      }
    }
  }

  async function handleShowDirections() {
    setDirectionsError('');
    setLocationRecoveryNeeded(false);
    if (!window.isSecureContext) {
      setDirectionsError(t('Location access requires a secure HTTPS connection. Open this page using its https:// address.'));
      setLocationRecoveryNeeded(true);
      setShowManualSearch(true);
      return;
    }
    if (!navigator.geolocation) {
      setDirectionsError(t('This browser does not support location access. Enter a starting place below instead.'));
      setLocationRecoveryNeeded(true);
      setShowManualSearch(true);
      return;
    }

    setLoadingDirections(true);
    setRoute(null);
    setLastStart(null);
    // Query permission status where available, but start getCurrentPosition immediately in the
    // click handler so Safari and other browsers can show their native permission prompt.
    try {
      if (navigator.permissions?.query) {
        void navigator.permissions.query({ name: 'geolocation' }).then(({ state }) => setLocationPermission(state)).catch(() => undefined);
      }
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: false,
          maximumAge: 60_000,
          timeout: 20_000,
        });
      });
      const start: RouteCoordinate = [position.coords.longitude, position.coords.latitude];
      await calculateRoute(start, t('Your current location'));
    } catch (error) {
      setDirectionsError(locationErrorMessage(error, t));
      setLocationRecoveryNeeded(true);
      setShowManualSearch(true);
      setLoadingDirections(false);
    }
  }

  async function handlePlaceSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = placeQuery.trim();
    if (query.length < 3) {
      setPlaceSearchError(t('Enter at least 3 characters to search for a starting place.'));
      return;
    }
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearchingPlaces(true);
    setPlaceSearchError('');
    setPlaces([]);
    try {
      const results = await searchPlaces(query, controller.signal);
      setPlaces(results);
      if (!results.length) setPlaceSearchError(t('No places found. Try a nearby town, barangay, or landmark.'));
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') {
        setPlaceSearchError(error instanceof Error && error.message ? t(error.message) : t('Place search failed. Check your connection and try again.'));
      }
    } finally {
      if (searchAbort.current === controller) searchAbort.current = null;
      setSearchingPlaces(false);
    }
  }

  function selectPlace(place: PlaceResult) {
    const point: RouteCoordinate = [Number(place.lon), Number(place.lat)];
    setPlaces([]);
    setPlaceQuery(place.display_name);
    setPlaceSearchError('');
    void calculateRoute(point, place.display_name);
  }

  return (
    <section className="min-w-0 overflow-hidden rounded-[24px] border border-[var(--line)] bg-white shadow-[0_18px_50px_rgba(27,54,68,0.10)]">
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold text-[#087fa1]">
            <DuotoneMapPinIcon className="h-4 w-4" aria-hidden="true" />
            {t('Find our shop')}
          </p>
          <h2 className="mt-1.5 text-xl font-semibold tracking-tight text-[var(--ink-strong)]">{t('RJ Print HUB')}</h2>
          <p className="mt-1 max-w-md text-sm leading-5 text-[var(--ink-muted)]">{t(SHOP_LOCATION)}</p>
          <p className="mt-2 max-w-xl text-xs leading-5 text-[var(--ink-muted)]">{t('Directions are calculated only after you choose a starting point. Your coordinates are used temporarily in this page and sent to the OSRM routing service; RJ Print HUB does not save them.')}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 self-start">
          <button
            type="button"
            disabled={loadingDirections}
            onClick={() => void handleShowDirections()}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0799bf] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] disabled:cursor-wait disabled:opacity-70"
          >
            {loadingDirections ? t('Finding route…') : t('Show directions')}
            {loadingDirections
              ? <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              : <DuotoneMapPinIcon className="h-4 w-4" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => setShowManualSearch((visible) => !visible)}
            className="min-h-11 rounded-xl border border-[var(--line)] bg-white px-3 py-2 text-sm font-semibold text-[var(--ink-strong)] transition-colors hover:bg-[var(--surface-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
          >
            {showManualSearch ? t('Hide manual start') : t('Enter starting location')}
          </button>
        </div>
      </div>

      <div className="border-t border-[var(--line)]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-xs font-medium text-[var(--ink-muted)] sm:px-5">
          <span>{t('Route from your starting location to RJ Print HUB.')}</span>
          {locationPermission && <span>{t(`Location permission: ${locationPermission}.`)}</span>}
        </div>

        {directionsError && (
          <div className="border-t border-[#F1D0C7] bg-[#FFF7F4] px-4 py-3 text-sm leading-5 text-[#A43A2B] sm:px-5" role="alert">
            <p>{directionsError}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={loadingDirections}
                onClick={() => lastStart ? void calculateRoute(lastStart.point, lastStart.label) : void handleShowDirections()}
                className="rounded-lg border border-[#DDA99D] bg-white px-3 py-1.5 text-sm font-semibold text-[#8D3025] hover:bg-[#FFF1EC] disabled:opacity-60"
              >
                {t('Retry')}
              </button>
              <button type="button" onClick={() => setShowManualSearch(true)} className="text-sm font-semibold underline underline-offset-2">
                {t('Enter a starting place instead')}
              </button>
            </div>
            {locationRecoveryNeeded && (
              <details className="mt-2 text-xs text-[#74382E]">
                <summary className="cursor-pointer font-semibold">{t('How to enable location access')}</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>{t('Chrome or Edge: open the site controls beside the address, set Location to Allow, then reload this page.')}</li>
                  <li>{t('Firefox: open the site permissions from the address bar, allow Location, then retry.')}</li>
                  <li>{t('Safari on Mac: Safari Settings → Websites → Location, allow this site.')}</li>
                  <li>{t('iPhone or iPad: Settings → Privacy & Security → Location Services → Safari Websites; also allow location for this site in Safari.')}</li>
                  <li>{t('Android: turn on device Location and allow Location in the browser site settings.')}</li>
                </ul>
              </details>
            )}
          </div>
        )}

        {showManualSearch && (
          <div className="border-t border-[var(--line)] bg-[var(--surface-soft)] px-4 py-4 sm:px-5">
            <form onSubmit={(event) => void handlePlaceSearch(event)} className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="shop-route-start" className="sr-only">{t('Starting place or address')}</label>
              <input
                id="shop-route-start"
                type="search"
                autoComplete="street-address"
                value={placeQuery}
                onChange={(event) => setPlaceQuery(event.target.value)}
                placeholder={t('Enter a town, barangay, landmark, or address')}
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--line)] bg-white px-3 text-sm text-[var(--ink-strong)] outline-none focus:border-[#0799bf] focus:ring-2 focus:ring-[#0799bf]/20"
              />
              <button
                type="submit"
                disabled={searchingPlaces || loadingDirections}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-[#0799bf] bg-white px-4 text-sm font-semibold text-[#087fa1] hover:bg-[#EAF7FA] disabled:cursor-wait disabled:opacity-60"
              >
                {searchingPlaces ? <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
                {searchingPlaces ? t('Searching…') : t('Search places')}
              </button>
            </form>
            <p className="mt-2 text-xs leading-5 text-[var(--ink-muted)]">{t('Place search uses OpenStreetMap Nominatim. The search text is sent to OpenStreetMap; selected coordinates are used for this route only and are not saved by RJ Print HUB.')}</p>
            {placeSearchError && <p className="mt-2 text-sm text-[#A43A2B]" role="status">{placeSearchError}</p>}
            {places.length > 0 && (
              <ul className="mt-3 divide-y divide-[var(--line)] overflow-hidden rounded-xl border border-[var(--line)] bg-white" aria-label={t('Starting place search results')}>
                {places.map((place) => (
                  <li key={place.place_id}>
                    <button type="button" onClick={() => selectPlace(place)} className="min-h-11 w-full px-3 py-2 text-left text-sm leading-5 text-[var(--ink-strong)] hover:bg-[#EAF7FA] focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0799bf]">
                      {place.display_name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {route ? (
          <>
            <div className="flex flex-wrap gap-x-5 gap-y-2 px-4 pb-3 text-sm font-semibold text-[var(--ink-strong)] sm:px-5">
              <span>{formatDistance(route.distance)}</span>
              <span>{Math.max(1, Math.round(route.duration / 60))} min drive</span>
              <span>{t('Driving directions')}</span>
              <span className="w-full text-xs font-medium text-[var(--ink-muted)]">{t('Starting from:')} {route.startLabel}</span>
            </div>
            <ShopRouteMap coordinates={route.coordinates} start={route.start} startLabel={route.startLabel} destination={route.destination} />
            <ol className="max-h-64 space-y-1 overflow-y-auto px-4 py-3 sm:px-5 sm:py-4" aria-label={t('Driving directions')}>
              {route.steps.map((step, index) => (
                <li key={`${index}-${step.maneuver.type}`} className="flex min-h-9 items-start gap-3 rounded-lg px-2 py-1.5 text-sm leading-5 text-[var(--ink-strong)]">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#E7F5F9] text-[10px] font-bold text-[#087fa1]">{index + 1}</span>
                  <span className="min-w-0 flex-1">{t(instructionForStep(step))}</span>
                  <span className="shrink-0 text-xs tabular-nums text-[var(--ink-muted)]">{formatDistance(step.distance)}</span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <div className="relative isolate h-[18rem] overflow-hidden bg-[#F2F6F6] sm:h-[21rem] lg:h-[23rem]">
            <iframe
              title={t('Map showing the RJ Print HUB shop in Andili, Mawab')}
              src={mapUrl}
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
              className="absolute inset-0 h-full w-full border-0"
            />
            <div className="pointer-events-none absolute left-1/2 top-1/2 z-10 flex -translate-x-1/2 -translate-y-[92%] flex-col items-center">
              <span className="mb-2 max-w-[min(15rem,75vw)] truncate rounded-lg border border-[#D9E4E7] bg-white px-3 py-2 text-xs font-semibold text-[#263943] shadow-lg sm:text-sm">{t('RJ Print HUB')}</span>
              <span className="grid h-11 w-11 place-items-center rounded-full border-[3px] border-white bg-[#0799bf] text-white shadow-[0_4px_14px_rgba(8,127,161,0.35)]">
                <DuotoneMapPinIcon className="h-6 w-6" aria-hidden="true" />
              </span>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 border-t border-[var(--line)] bg-[var(--surface-soft)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2 text-xs leading-5 text-[var(--ink-muted)]">
            <DuotoneMapPinIcon className="h-4 w-4 shrink-0 text-[#087fa1]" aria-hidden="true" />
            <span>{t('Located in Andili, Mawab, Davao de Oro.')}</span>
          </div>
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="shrink-0 text-[10px] text-[#52636B] underline decoration-[#9AAAB0] underline-offset-2">© OpenStreetMap</a>
        </div>
      </div>
    </section>
  );
}
