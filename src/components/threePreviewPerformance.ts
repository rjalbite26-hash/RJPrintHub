import type { WebGLRenderer } from 'three';

interface NavigatorWithDeviceHints extends Navigator {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
}

export interface PreviewRenderScheduler {
  invalidate: () => void;
  dispose: () => void;
}

interface ScheduledPreview {
  renderFrame: (time: number) => boolean;
  inViewport: boolean;
  dirty: boolean;
  disposed: boolean;
}

const scheduledPreviews = new Set<ScheduledPreview>();
let sharedFrame: number | null = null;
let sharedPageVisible = true;
let visibilityListenerInstalled = false;

function requestSharedPreviewFrame() {
  if (sharedFrame !== null || !sharedPageVisible) return;
  let hasWork = false;
  for (const preview of scheduledPreviews) {
    if (!preview.disposed && preview.inViewport && preview.dirty) {
      hasWork = true;
      break;
    }
  }
  if (!hasWork) return;

  sharedFrame = window.requestAnimationFrame((time) => {
    sharedFrame = null;
    for (const preview of scheduledPreviews) {
      if (preview.disposed || !preview.inViewport || !preview.dirty) continue;
      preview.dirty = preview.renderFrame(time);
    }
    requestSharedPreviewFrame();
  });
}

function installSharedVisibilityListener() {
  if (visibilityListenerInstalled) return;
  visibilityListenerInstalled = true;
  sharedPageVisible = document.visibilityState !== 'hidden';
  document.addEventListener('visibilitychange', () => {
    sharedPageVisible = document.visibilityState !== 'hidden';
    if (sharedPageVisible) {
      for (const preview of scheduledPreviews) {
        if (!preview.disposed) preview.dirty = true;
      }
      requestSharedPreviewFrame();
    } else if (sharedFrame !== null) {
      window.cancelAnimationFrame(sharedFrame);
      sharedFrame = null;
    }
  });
}

/** Cap canvas resolution for small or resource-constrained devices. */
export function getInitialPreviewPixelRatio(maxPixelRatio: number, quality = 1) {
  const nav = navigator as NavigatorWithDeviceHints;
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  const lowEnd = nav.connection?.saveData
    || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)
    || (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2);

  const deviceCap = lowEnd ? 1 : isMobile ? 1.1 : 1.35;
  return Math.min(window.devicePixelRatio || 1, maxPixelRatio, deviceCap) * quality;
}

/** Lower the drawing buffer and shadows for visible background cards, then restore them for the active card. */
export function applyPreviewQuality(renderer: WebGLRenderer, stage: HTMLElement, maxPixelRatio: number, active: boolean) {
  renderer.setPixelRatio(getInitialPreviewPixelRatio(maxPixelRatio, active ? 1 : 0.62));
  renderer.shadowMap.enabled = active;
  const { width, height } = stage.getBoundingClientRect();
  if (width > 0 && height > 0) renderer.setSize(width, height, false);
}

/** Return a lower shadow map size on resource-constrained devices. */
export function getPreviewShadowMapSize() {
  const nav = navigator as NavigatorWithDeviceHints;
  const lowEnd = nav.connection?.saveData
    || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)
    || (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2);
  return lowEnd ? 256 : 512;
}

export function shouldAntialiasPreview() {
  const nav = navigator as NavigatorWithDeviceHints;
  const lowEnd = nav.connection?.saveData
    || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)
    || (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2);
  return !lowEnd;
}

export function getPreviewTextureAnisotropy() {
  const nav = navigator as NavigatorWithDeviceHints;
  const lowEnd = nav.connection?.saveData
    || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)
    || (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2);
  return lowEnd ? 2 : 4;
}

/** Use the static preview only when the browser has no WebGL API at all. */
export function shouldUseStaticPreview() {
  return typeof WebGLRenderingContext === 'undefined'
    && typeof WebGL2RenderingContext === 'undefined';
}

/**
 * Render only when something changes. Damped rotations and explicitly animated
 * surfaces can request another frame by returning true from renderFrame.
 * The loop is suspended when the stage leaves the viewport or the tab hides.
 */
export function createPreviewRenderScheduler(
  stage: HTMLElement,
  renderFrame: (time: number) => boolean,
): PreviewRenderScheduler {
  installSharedVisibilityListener();
  const preview: ScheduledPreview = {
    renderFrame,
    inViewport: typeof IntersectionObserver === 'undefined',
    dirty: false,
    disposed: false,
  };
  scheduledPreviews.add(preview);
  const intersectionObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
    preview.inViewport = Boolean(entry?.isIntersecting);
    if (preview.inViewport) {
      preview.dirty = true;
      requestSharedPreviewFrame();
    }
  }, { rootMargin: '0px' });
  intersectionObserver?.observe(stage);

  return {
    invalidate: () => {
      if (preview.disposed) return;
      preview.dirty = true;
      requestSharedPreviewFrame();
    },
    dispose: () => {
      preview.disposed = true;
      preview.dirty = false;
      scheduledPreviews.delete(preview);
      intersectionObserver?.disconnect();
    },
  };
}

/** Best-effort renderer cleanup used by preview teardown. */
export function disposePreviewRenderer(renderer: WebGLRenderer) {
  renderer.dispose();
  renderer.forceContextLoss();
}
