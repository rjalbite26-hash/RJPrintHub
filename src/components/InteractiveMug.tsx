import { useEffect, useRef, type PointerEvent } from 'react';
import * as THREE from 'three';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { applyPreviewQuality, createPreviewRenderScheduler, disposePreviewRenderer, getPreviewShadowMapSize, getPreviewTextureAnisotropy, shouldAntialiasPreview, shouldUseStaticPreview, type PreviewRenderScheduler } from './threePreviewPerformance';

export interface MugPreviewCaptureRef {
  current: (() => string | undefined) | null;
}

interface InteractiveMugProps {
  active: boolean;
  renderPreview: boolean;
  artwork: string | null;
  adjustment: MugArtworkAdjustment;
  previewCaptureRef: MugPreviewCaptureRef;
  onDraggingChange: (dragging: boolean) => void;
}

const MUG_RADIUS = 0.8;
const MUG_HEIGHT = 1.9;
const PRINT_ARC = 5.0;
const HANDLE_ANGLE = Math.PI / 2;
const PRINT_START_ANGLE = HANDLE_ANGLE + (Math.PI * 2 - PRINT_ARC) / 2;
const PRINT_HEIGHT = (8 / 9.5) * MUG_HEIGHT;
const DEFAULT_MUG_ARTWORK = '/products/mug-default-artwork.webp';

let defaultMugArtworkImagePromise: Promise<HTMLImageElement> | undefined;

function loadArtworkImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Unable to read the uploaded artwork.'));
    image.src = source;
    if (image.complete && image.naturalWidth > 0) resolve(image);
  });
}

function loadDefaultMugArtworkImage(): Promise<HTMLImageElement> {
  if (!defaultMugArtworkImagePromise) {
    defaultMugArtworkImagePromise = loadArtworkImage(DEFAULT_MUG_ARTWORK)
      .catch(() => loadArtworkImage('/products/mug-default-artwork.png'))
      .then(async (image) => {
        if (typeof image.decode === 'function') await image.decode().catch(() => undefined);
        return image;
      })
      .catch((error: unknown) => {
        defaultMugArtworkImagePromise = undefined;
        throw error;
      });
  }
  return defaultMugArtworkImagePromise;
}

/** Load and decode the showcase artwork while the preview is idle, before the mug is selected. */
export async function preloadInteractiveMugAssets(): Promise<void> {
  await loadDefaultMugArtworkImage();
}

async function loadArtworkTexture(source: string, adjustment: MugArtworkAdjustment): Promise<THREE.CanvasTexture> {
  const image = source === DEFAULT_MUG_ARTWORK
    ? await loadDefaultMugArtworkImage()
    : await loadArtworkImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 480;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to create the mug artwork preview.');

  // Cover the 20 × 8 cm print canvas and retain the image aspect ratio.
  const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * adjustment.zoom;
  const width = image.width * scale;
  const height = image.height * scale;
  const overflowX = Math.max(0, width - canvas.width) / 2;
  const overflowY = Math.max(0, height - canvas.height) / 2;
  const x = (canvas.width - width) / 2 + (adjustment.horizontal / 50) * overflowX;
  const y = (canvas.height - height) / 2 + (adjustment.vertical / 50) * overflowY;
  context.drawImage(image, x, y, width, height);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = getPreviewTextureAnisotropy();
  return texture;
}

function createPrintSurface(texture: THREE.Texture | null) {
  const geometry = new THREE.BufferGeometry();
  const segments = 160;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const startAngle = PRINT_START_ANGLE;
  const surfaceRadius = MUG_RADIUS + 0.006;

  for (let column = 0; column <= segments; column += 1) {
    const u = column / segments;
    const angle = startAngle + PRINT_ARC * u;
    const x = Math.sin(angle) * surfaceRadius;
    const z = Math.cos(angle) * surfaceRadius;
    positions.push(x, PRINT_HEIGHT / 2, z, x, -PRINT_HEIGHT / 2, z);
    uvs.push(u, 1, u, 0);

    if (column < segments) {
      const top = column * 2;
      const bottom = top + 1;
      const nextTop = top + 2;
      const nextBottom = top + 3;
      indices.push(top, bottom, nextTop, bottom, nextBottom, nextTop);
    }
  }

  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  return { mesh: new THREE.Mesh(geometry, material), geometry, material };
}

function createMug() {
  const group = new THREE.Group();
  const ceramic = new THREE.MeshStandardMaterial({ color: '#fbfbf9', roughness: 0.2, metalness: 0.015 });
  const disposables: Array<THREE.Material | THREE.BufferGeometry> = [ceramic];

  // One continuous lathed profile forms the outer wall, rolled lip, inner wall and basin.
  const profile = [
    new THREE.Vector2(0, -0.95),
    new THREE.Vector2(0.61, -0.95),
    new THREE.Vector2(0.69, -0.935),
    new THREE.Vector2(0.755, -0.89),
    new THREE.Vector2(0.79, -0.82),
    new THREE.Vector2(0.8, -0.72),
    new THREE.Vector2(0.8, 0.79),
    new THREE.Vector2(0.795, 0.86),
    new THREE.Vector2(0.775, 0.915),
    new THREE.Vector2(0.742, 0.945),
    new THREE.Vector2(0.705, 0.94),
    new THREE.Vector2(0.682, 0.91),
    new THREE.Vector2(0.675, 0.85),
    new THREE.Vector2(0.675, -0.68),
    new THREE.Vector2(0.65, -0.745),
    new THREE.Vector2(0.59, -0.79),
    new THREE.Vector2(0, -0.8),
  ];
  const bodyGeometry = new THREE.LatheGeometry(profile, 96);
  const body = new THREE.Mesh(bodyGeometry, ceramic);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);
  disposables.push(bodyGeometry);

  // The wrap ends meet in the handle gap, leaving the handle unprinted.
  const handleStartAngle = (Math.PI * 4) / 3;
  const handleGeometry = new THREE.TorusGeometry(0.44, 0.075, 24, 64, handleStartAngle);
  // Leave the inside-facing arc open so the handle stops at the mug wall.
  handleGeometry.rotateZ(handleStartAngle);
  const handle = new THREE.Mesh(handleGeometry, ceramic);
  handle.position.set(0.91, 0, 0);
  handle.scale.set(0.76, 1.22, 0.82);
  handle.castShadow = true;
  handle.receiveShadow = true;
  group.add(handle);
  disposables.push(handleGeometry);

  const printSurface = createPrintSurface(null);
  printSurface.mesh.renderOrder = 1;
  group.add(printSurface.mesh);
  disposables.push(printSurface.geometry, printSurface.material);

  return { group, disposables, printMaterial: printSurface.material };
}

interface MugDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startRotationX: number;
  startRotationY: number;
}

export function InteractiveMug({
  active,
  renderPreview,
  artwork,
  adjustment,
  previewCaptureRef,
  onDraggingChange,
}: InteractiveMugProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const mugRef = useRef<THREE.Group | null>(null);
  const printMaterialRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const targetRef = useRef({ x: 0, y: 0 });
  const invalidatePreviewRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<MugDrag | null>(null);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (!renderPreview) {
      stage.dataset.webgl = 'deferred';
      return;
    }
    stage.dataset.webgl = 'loading';
    if (shouldUseStaticPreview()) {
      stage.dataset.webgl = 'unavailable';
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: shouldAntialiasPreview(),
        powerPreference: 'high-performance',
      });
    } catch {
      stage.dataset.webgl = 'unavailable';
      return;
    }

    applyPreviewQuality(renderer, stage, 1.8, active);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = active;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    stage.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    camera.position.set(0.04, 0.57, 3.75);
    camera.lookAt(0.04, -0.19, 0);
    previewCaptureRef.current = () => {
      try {
        const currentRenderer = rendererRef.current;
        if (!currentRenderer) return undefined;
        currentRenderer.render(scene, camera);
        return currentRenderer.domElement.toDataURL('image/png');
      } catch {
        return undefined;
      }
    };

    scene.add(new THREE.HemisphereLight('#ffffff', '#c7c8c8', 2.0));
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.6);
    keyLight.position.set(-3.8, 5.3, 4.8);
    keyLight.castShadow = true;
    keyLight.shadow.radius = 5;
    const shadowMapSize = getPreviewShadowMapSize();
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    keyLight.shadow.camera.left = -3;
    keyLight.shadow.camera.right = 3;
    keyLight.shadow.camera.top = 3;
    keyLight.shadow.camera.bottom = -3;
    keyLight.shadow.bias = -0.00025;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight('#e9f3ff', 1.1);
    fillLight.position.set(4, 2.8, 2);
    scene.add(fillLight);

    const { group, disposables, printMaterial } = createMug();
    group.position.y = 0.03;
    group.rotation.set(targetRef.current.x, targetRef.current.y, 0);
    scene.add(group);
    mugRef.current = group;
    printMaterialRef.current = printMaterial;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.ShadowMaterial({ opacity: 0.14 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.965;
    floor.receiveShadow = true;
    scene.add(floor);

    let scheduler: PreviewRenderScheduler | null = null;
    const resize = () => {
      const { width, height } = stage.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      const previousFrameHeight = window.matchMedia('(max-width: 520px)').matches
        ? 240
        : height * 0.6;
      camera.zoom = Math.min(1, previousFrameHeight / height);
      camera.updateProjectionMatrix();
      scheduler?.invalidate();
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    scheduler = createPreviewRenderScheduler(stage, () => {
      const mug = mugRef.current;
      if (!mug) return false;
      const deltaX = targetRef.current.x - mug.rotation.x;
      const deltaY = targetRef.current.y - mug.rotation.y;
      mug.rotation.x += deltaX * 0.18;
      mug.rotation.y += deltaY * 0.18;
      if (Math.abs(deltaX) < 0.001) mug.rotation.x = targetRef.current.x;
      if (Math.abs(deltaY) < 0.001) mug.rotation.y = targetRef.current.y;
      renderer.render(scene, camera);
      stage.dataset.webgl = 'ready';
      return Math.abs(deltaX) >= 0.001 || Math.abs(deltaY) >= 0.001;
    });
    invalidatePreviewRef.current = scheduler.invalidate;
    scheduler.invalidate();

    return () => {
      scheduler?.dispose();
      scheduler = null;
      invalidatePreviewRef.current = null;
      resizeObserver.disconnect();
      if (previewCaptureRef.current) previewCaptureRef.current = null;
      rendererRef.current = null;
      mugRef.current = null;
      printMaterialRef.current = null;
      for (const resource of disposables) resource.dispose();
      printMaterial.map?.dispose();
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      disposePreviewRenderer(renderer);
      renderer.domElement.remove();
    };
  }, [previewCaptureRef, renderPreview]);

  useEffect(() => {
    const renderer = rendererRef.current;
    const stage = stageRef.current;
    if (!renderer || !stage) return;
    applyPreviewQuality(renderer, stage, 1.8, active);
    invalidatePreviewRef.current?.();
  }, [active]);

  useEffect(() => {
    const material = printMaterialRef.current;
    if (!material) return;

    let cancelled = false;
    let nextTexture: THREE.CanvasTexture | undefined;
    const texturePromise = loadArtworkTexture(artwork ?? DEFAULT_MUG_ARTWORK, adjustment);
    texturePromise
      .then((texture) => {
        if (!texture) return;
        nextTexture = texture;
        if (cancelled) {
          texture.dispose();
          return;
        }
        const previousTexture = material.map;
        material.map = texture;
        material.needsUpdate = true;
        if (previousTexture) previousTexture.dispose();
        invalidatePreviewRef.current?.();
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (nextTexture && material.map !== nextTexture) nextTexture.dispose();
    };
  }, [active, artwork, adjustment.horizontal, adjustment.vertical, adjustment.zoom, renderPreview]);

  useEffect(() => {
    invalidatePreviewRef.current?.();
  }, [active]);

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!active || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startRotationX: targetRef.current.x,
      startRotationY: targetRef.current.y,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      dragRef.current = null;
      return;
    }
    onDraggingChange(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const sensitivity = 0.009;
    targetRef.current.y = drag.startRotationY + (event.clientX - drag.startX) * sensitivity;
    targetRef.current.x = THREE.MathUtils.clamp(
      drag.startRotationX + (event.clientY - drag.startY) * sensitivity,
      -0.82,
      0.82,
    );
    invalidatePreviewRef.current?.();
  };

  const finishDrag = (pointerId: number, reset = false) => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    onDraggingChange(false);
    if (reset) {
      targetRef.current = { x: 0, y: 0 };
      invalidatePreviewRef.current?.();
    }
  };

  const handlePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    finishDrag(event.pointerId, true);
  };

  const handleLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    finishDrag(event.pointerId, true);
  };

  return (
    <div
      className="interactive-mug"
      data-dragging={dragRef.current !== null}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishDrag(event.pointerId)}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onKeyDown={(event) => {
        if (!active) return;
        const step = 0.16;
        if (event.key === 'ArrowLeft') targetRef.current.y -= step;
        else if (event.key === 'ArrowRight') targetRef.current.y += step;
        else if (event.key === 'ArrowUp') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x - step, -0.82, 0.82);
        else if (event.key === 'ArrowDown') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x + step, -0.82, 0.82);
        else if (event.key === 'Home' || event.key === 'Escape') targetRef.current = { x: 0, y: 0 };
        else return;
        event.preventDefault();
        invalidatePreviewRef.current?.();
      }}
      role="group"
      aria-label="Interactive 3D mug preview. Drag to rotate horizontally and vertically, or focus and use the arrow keys."
      aria-disabled={!active}
      tabIndex={active ? 0 : -1}
    >
      <div className="interactive-mug__stage" ref={stageRef} data-webgl={renderPreview ? 'loading' : 'deferred'} />
      <div className="interactive-mug__fallback" aria-hidden="true">
        <img src="/products/mug-no-box.png" alt="" loading="lazy" decoding="async" />
        <span>3D preview unavailable in this browser.</span>
      </div>
    </div>
  );
}
