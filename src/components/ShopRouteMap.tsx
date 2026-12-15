import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { MapPin, Minus, Plus } from 'lucide-react';

export type RouteCoordinate = [longitude: number, latitude: number];

interface ShopRouteMapProps {
  coordinates: RouteCoordinate[];
  start: RouteCoordinate;
  startLabel: string;
  destination: RouteCoordinate;
  showRoute?: boolean;
  initialZoom?: number;
  showDestinationLabel?: boolean;
  destinationLabel?: string;
}

interface Point {
  x: number;
  y: number;
}

interface Tile {
  key: string;
  url: string;
  left: number;
  top: number;
}

const TILE_SIZE = 256;
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

function project([longitude, latitude]: RouteCoordinate, zoom: number): Point {
  const worldSize = TILE_SIZE * 2 ** zoom;
  const clampedLatitude = Math.max(-85.05112878, Math.min(85.05112878, latitude));
  const sinLatitude = Math.sin((clampedLatitude * Math.PI) / 180);
  return {
    x: ((longitude + 180) / 360) * worldSize,
    y: (0.5 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (4 * Math.PI)) * worldSize,
  };
}

export function ShopRouteMap({
  coordinates,
  start,
  startLabel,
  destination,
  showRoute = true,
  initialZoom = 15,
  showDestinationLabel = false,
  destinationLabel = 'RJ Print HUB',
}: ShopRouteMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const activePointersRef = useRef(new Map<number, Point>());
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const pinchRef = useRef<{
    pointerIds: [number, number];
    startDistance: number;
    startZoom: number;
    fitZoom: number;
    worldXAtZoomZero: number;
    worldYAtZoomZero: number;
    centerXAtStart: number;
    centerYAtStart: number;
  } | null>(null);
  const wheelDelta = useRef(0);
  const [size, setSize] = useState({ width: 900, height: 370 });
  const [zoomOffset, setZoomOffset] = useState(0);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [failedTiles, setFailedTiles] = useState<Set<string>>(() => new Set());
  const [settledTiles, setSettledTiles] = useState<Set<string>>(() => new Set());

  const bounds = useMemo(() => {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    coordinates.forEach((coordinate) => {
      const point = project(coordinate, 0);
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    });
    const spanX = Math.max(0.00001, maxX - minX);
    const spanY = Math.max(0.00001, maxY - minY);
    const fit = Math.min((size.width - 104) / spanX, (size.height - 104) / spanY);
    const fittedZoom = coordinates.length > 1
      ? Math.max(7, Math.min(19, Math.floor(Math.log2(Math.max(fit, 1)))))
      : Math.max(7, Math.min(19, Math.round(initialZoom)));
    const zoom = Math.max(7, Math.min(19, fittedZoom + zoomOffset));
    // min/max are projected at zoom 0, so only the zoom scale belongs here.
    // Multiplying by TILE_SIZE again shifts the center 256x off the tile grid.
    const zoomScale = 2 ** zoom;
    return {
      zoom,
      center: { x: ((minX + maxX) / 2) * zoomScale, y: ((minY + maxY) / 2) * zoomScale },
    };
  }, [coordinates, initialZoom, size, zoomOffset]);

  const interactionRef = useRef({ zoom: bounds.zoom, size, dragOffset });
  interactionRef.current = { zoom: bounds.zoom, size, dragOffset };

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const updateSize = (width: number, height: number) => setSize({
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    });
    const measure = () => {
      const rect = element.getBoundingClientRect();
      updateSize(rect.width, rect.height);
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(([entry]) => {
        if (entry) updateSize(entry.contentRect.width, entry.contentRect.height);
      });
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
    };
  }, []);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      wheelDelta.current += event.deltaY;
      if (Math.abs(wheelDelta.current) < 60) return;
      const zoomDirection = wheelDelta.current < 0 ? 1 : -1;
      wheelDelta.current = 0;
      const current = interactionRef.current;
      const nextZoom = Math.max(7, Math.min(19, current.zoom + zoomDirection));
      const zoomChange = nextZoom - current.zoom;
      if (zoomChange === 0) return;

      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const pointerX = ((event.clientX - rect.left) / rect.width) * current.size.width;
      const pointerY = ((event.clientY - rect.top) / rect.height) * current.size.height;
      const scale = 2 ** zoomChange;
      setDragOffset({
        x: pointerX - current.size.width / 2 - scale * (pointerX - current.size.width / 2 - current.dragOffset.x),
        y: pointerY - current.size.height / 2 - scale * (pointerY - current.size.height / 2 - current.dragOffset.y),
      });
      setZoomOffset((current) => current + zoomChange);
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, []);

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, a')) return;
    const pointers = activePointersRef.current;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: dragOffset.x,
      offsetY: dragOffset.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    if (pointers.size === 2) {
      const entries = [...pointers.entries()];
      const [firstId, first] = entries[0]!;
      const [secondId, second] = entries[1]!;
      const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 };
      const rect = event.currentTarget.getBoundingClientRect();
      const midpointX = midpoint.x - rect.left;
      const midpointY = midpoint.y - rect.top;
      const current = interactionRef.current;
      const worldX = bounds.center.x - current.size.width / 2 - current.dragOffset.x + midpointX;
      const worldY = bounds.center.y - current.size.height / 2 - current.dragOffset.y + midpointY;
      pinchRef.current = {
        pointerIds: [firstId, secondId],
        startDistance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        startZoom: current.zoom,
        fitZoom: current.zoom - zoomOffset,
        worldXAtZoomZero: worldX / 2 ** current.zoom,
        worldYAtZoomZero: worldY / 2 ** current.zoom,
        centerXAtStart: bounds.center.x,
        centerYAtStart: bounds.center.y,
      };
      dragRef.current = null;
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (activePointersRef.current.has(event.pointerId)) {
      activePointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    const pinch = pinchRef.current;
    if (pinch) {
      const first = activePointersRef.current.get(pinch.pointerIds[0]);
      const second = activePointersRef.current.get(pinch.pointerIds[1]);
      if (!first || !second) return;
      event.preventDefault();
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y));
      const targetZoom = Math.max(7, Math.min(19, Math.round(pinch.startZoom + Math.log2(distance / pinch.startDistance))));
      const rect = event.currentTarget.getBoundingClientRect();
      const midpointX = (first.x + second.x) / 2 - rect.left;
      const midpointY = (first.y + second.y) / 2 - rect.top;
      const zoomScale = 2 ** (targetZoom - pinch.startZoom);
      const worldX = pinch.worldXAtZoomZero * 2 ** targetZoom;
      const worldY = pinch.worldYAtZoomZero * 2 ** targetZoom;
      setDragOffset({
        x: pinch.centerXAtStart * zoomScale - size.width / 2 + midpointX - worldX,
        y: pinch.centerYAtStart * zoomScale - size.height / 2 + midpointY - worldY,
      });
      setZoomOffset(targetZoom - pinch.fitZoom);
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDragOffset({
      x: drag.offsetX + event.clientX - drag.startX,
      y: drag.offsetY + event.clientY - drag.startY,
    });
  }

  function finishPointerDrag(event: ReactPointerEvent<HTMLDivElement>) {
    activePointersRef.current.delete(event.pointerId);
    if (pinchRef.current) {
      pinchRef.current = null;
      const remaining = [...activePointersRef.current.entries()][0];
      if (remaining) {
        const [pointerId, point] = remaining;
        dragRef.current = { pointerId, startX: point.x, startY: point.y, offsetX: dragOffset.x, offsetY: dragOffset.y };
        return;
      }
      dragRef.current = null;
      setDragging(false);
      return;
    }
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function cancelPointerDrag(event: ReactPointerEvent<HTMLDivElement>) {
    activePointersRef.current.delete(event.pointerId);
    if (pinchRef.current) pinchRef.current = null;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      if (activePointersRef.current.size === 0) setDragging(false);
      return;
    }
    dragRef.current = null;
    setDragging(false);
  }

  const originX = bounds.center.x - size.width / 2 - dragOffset.x;
  const originY = bounds.center.y - size.height / 2 - dragOffset.y;
  const firstTileX = Math.floor(originX / TILE_SIZE);
  const firstTileY = Math.floor(originY / TILE_SIZE);
  const lastTileX = Math.floor((originX + size.width) / TILE_SIZE);
  const lastTileY = Math.floor((originY + size.height) / TILE_SIZE);
  const tileCount = 2 ** bounds.zoom;
  const tiles: Tile[] = [];

  for (let tileY = firstTileY; tileY <= lastTileY; tileY += 1) {
    if (tileY < 0 || tileY >= tileCount) continue;
    for (let tileX = firstTileX; tileX <= lastTileX; tileX += 1) {
      const wrappedX = ((tileX % tileCount) + tileCount) % tileCount;
      const key = `${bounds.zoom}/${tileX}/${tileY}`;
      tiles.push({
        key,
        url: TILE_URL.replace('{z}', String(bounds.zoom)).replace('{x}', String(wrappedX)).replace('{y}', String(tileY)),
        left: tileX * TILE_SIZE - originX,
        top: tileY * TILE_SIZE - originY,
      });
    }
  }

  const routePoints = coordinates.map((coordinate) => {
    const point = project(coordinate, bounds.zoom);
    return `${point.x - originX},${point.y - originY}`;
  }).join(' ');
  const startPoint = project(start, bounds.zoom);
  const destinationPoint = project(destination, bounds.zoom);

  return (
    <div
      ref={mapRef}
      className={`relative h-[18rem] w-full min-w-0 max-w-full touch-none select-none overflow-hidden bg-[#E8EFF0] sm:h-[21rem] lg:h-[23rem] ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
      role="group"
      aria-label={`${showRoute ? `Map showing the driving route from ${startLabel} to RJ Print HUB.` : 'Map showing RJ Print HUB.'} Use the mouse wheel to zoom and drag to move the map.`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={cancelPointerDrag}
      onLostPointerCapture={cancelPointerDrag}
    >
      {tiles.some((tile) => !settledTiles.has(tile.key)) && (
        <p className="absolute left-2 top-2 z-20 rounded-md bg-white/95 px-2 py-1 text-[10px] font-medium text-[#52636B] shadow-sm" role="status">Loading map…</p>
      )}
      {tiles.map((tile) => (
        <img
          key={tile.key}
          src={tile.url}
          alt=""
          draggable={false}
          loading="eager"
          decoding="async"
          referrerPolicy="origin"
          className="pointer-events-none absolute max-w-none"
          style={{ left: tile.left, top: tile.top, width: TILE_SIZE, height: TILE_SIZE, zIndex: 0 }}
          onLoad={() => {
            setSettledTiles((current) => new Set(current).add(tile.key));
            setFailedTiles((current) => {
              if (!current.has(tile.key)) return current;
              const next = new Set(current);
              next.delete(tile.key);
              return next;
            });
          }}
          onError={() => {
            setSettledTiles((current) => new Set(current).add(tile.key));
            setFailedTiles((current) => new Set(current).add(tile.key));
          }}
        />
      ))}
      {showRoute && (
        <>
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{ zIndex: 2 }}
            viewBox={`0 0 ${size.width} ${size.height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polyline points={routePoints} fill="none" stroke="white" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
            <polyline points={routePoints} fill="none" stroke="#0799bf" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="pointer-events-none absolute h-5 w-5 rounded-full border-[3px] border-white bg-[#2563eb] shadow-md" style={{ left: startPoint.x - originX - 10, top: startPoint.y - originY - 10, zIndex: 3 }} aria-hidden="true" />
        </>
      )}
      {showDestinationLabel && (
        <span
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg border border-[#D9E4E7] bg-white px-3 py-2 text-xs font-semibold text-[#263943] shadow-lg sm:text-sm"
          style={{ left: destinationPoint.x - originX, top: destinationPoint.y - originY - 48, zIndex: 4 }}
          aria-hidden="true"
        >
          {destinationLabel}
        </span>
      )}
      <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-full drop-shadow-md" style={{ left: destinationPoint.x - originX, top: destinationPoint.y - originY, zIndex: 4 }} aria-hidden="true">
        <MapPin className="h-10 w-10 fill-[#0799bf] text-white" strokeWidth={1.8} />
      </span>
      <div className="absolute right-3 top-3 z-20 flex flex-col overflow-hidden rounded-xl border border-black/10 bg-white shadow-md">
        <button
          type="button"
          aria-label="Zoom in on route map"
          title="Zoom in"
          disabled={bounds.zoom >= 19}
          onClick={() => setZoomOffset((current) => current + 1)}
          className="grid h-11 w-11 place-items-center text-[#263943] transition-colors hover:bg-[#F2F6F6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0799bf] disabled:cursor-not-allowed disabled:text-[#A7B1B5]"
        >
          <Plus className="h-5 w-5" aria-hidden="true" />
        </button>
        <div className="h-px bg-[#E2E8EA]" aria-hidden="true" />
        <button
          type="button"
          aria-label="Zoom out on route map"
          title="Zoom out"
          disabled={bounds.zoom <= 7}
          onClick={() => setZoomOffset((current) => current - 1)}
          className="grid h-11 w-11 place-items-center text-[#263943] transition-colors hover:bg-[#F2F6F6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#0799bf] disabled:cursor-not-allowed disabled:text-[#A7B1B5]"
        >
          <Minus className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {failedTiles.size > 0 && (
        <p className="absolute bottom-12 left-2 z-20 max-w-[calc(100%-1rem)] rounded-md bg-white/95 px-2 py-1 text-[10px] font-medium text-[#52636B] shadow-sm" role="status">
          Some map tiles could not load.
        </p>
      )}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="absolute bottom-2 left-2 right-2 z-20 mx-auto w-fit max-w-[calc(100%-1rem)] rounded-md bg-white/95 px-2 py-1 text-center text-[9px] leading-4 text-[#52636B] shadow-sm underline decoration-[#9AAAB0] underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:text-[10px]">
        © OpenStreetMap contributors · Routing by OSRM
      </a>
    </div>
  );
}
