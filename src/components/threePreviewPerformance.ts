import type { WebGLRenderer } from 'three';

interface NavigatorWithDeviceHints extends Navigator {
  deviceMemory?: number;
  connection?: { saveData?: boolean };
}

export interface PreviewRenderScheduler {
  invalidate: () => void;
  dispose: () => void;
}

/** Cap canvas resolution for small or resource-constrained devices. */
export function getInitialPreviewPixelRatio(maxPixelRatio: number) {
  const nav = navigator as NavigatorWithDeviceHints;
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  const lowEnd = nav.connection?.saveData
    || (nav.deviceMemory !== undefined && nav.deviceMemory <= 2)
    || (nav.hardwareConcurrency !== undefined && nav.hardwareConcurrency <= 2);

  const deviceCap = lowEnd ? 1 : isMobile ? 1.1 : 1.35;
  return Math.min(window.devicePixelRatio || 1, maxPixelRatio, deviceCap);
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

/** Keep the image preview on devices that would struggle with WebGL or need data savings. */
export function shouldUseStaticPreview() {
  const nav = navigator as NavigatorWithDeviceHints;
  const veryLowMemory = nav.deviceMemory !== undefined && nav.deviceMemory <= 1;
  const constrainedDevice = nav.deviceMemory !== undefined
    && nav.deviceMemory <= 2
    && nav.hardwareConcurrency !== undefined
    && nav.hardwareConcurrency <= 4;
  return Boolean(nav.connection?.saveData || veryLowMemory || constrainedDevice);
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
  let frame: number | null = null;
  let inViewport = true;
  let disposed = false;
  let pageVisible = document.visibilityState !== 'hidden';

  const schedule = () => {
    if (disposed || !inViewport || !pageVisible || frame !== null) return;
    frame = window.requestAnimationFrame((time) => {
      frame = null;
      if (disposed || !inViewport || !pageVisible) return;
      if (renderFrame(time)) schedule();
    });
  };

  const intersectionObserver = typeof IntersectionObserver === 'undefined'
    ? null
    : new IntersectionObserver(([entry]) => {
      inViewport = Boolean(entry?.isIntersecting);
      if (inViewport) schedule();
      else if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
    }, { rootMargin: '0px' });
  intersectionObserver?.observe(stage);

  const handleVisibilityChange = () => {
    pageVisible = document.visibilityState !== 'hidden';
    if (pageVisible) schedule();
    else if (frame !== null) {
      window.cancelAnimationFrame(frame);
      frame = null;
    }
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  return {
    invalidate: schedule,
    dispose: () => {
      disposed = true;
      intersectionObserver?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
    },
  };
}

/** Best-effort renderer cleanup used by preview teardown. */
export function disposePreviewRenderer(renderer: WebGLRenderer) {
  renderer.dispose();
  renderer.forceContextLoss();
}
