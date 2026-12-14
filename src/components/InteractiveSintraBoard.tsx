import { useEffect, useRef, useState, type PointerEvent } from 'react';
import * as THREE from 'three';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { applyPreviewQuality, createPreviewRenderScheduler, disposePreviewRenderer, getPreviewShadowMapSize, getPreviewTextureAnisotropy, shouldAntialiasPreview, shouldUseStaticPreview, type PreviewRenderScheduler } from './threePreviewPerformance';

export type BoardOrientation = 'portrait' | 'landscape';

export interface BoardPreviewCaptureRef {
  current: (() => string | undefined) | null;
}

interface InteractiveSintraBoardProps {
  active: boolean;
  renderPreview: boolean;
  orientation: BoardOrientation;
  artwork: string | null;
  adjustment: MugArtworkAdjustment;
  holographic: boolean;
  holographicIntensity: number;
  previewCaptureRef: BoardPreviewCaptureRef;
  onDraggingChange: (dragging: boolean) => void;
}

interface BoardDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startRotationX: number;
  startRotationY: number;
}

const BODY_THICKNESS = 0.13;
const PRINT_MARGIN = 0;
const INITIAL_ROTATION = { x: -0.08, y: -0.16 };

function textureFromCanvas(canvas: HTMLCanvasElement) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = getPreviewTextureAnisotropy();
  return texture;
}

function createPlaceholderArtwork(orientation: BoardOrientation) {
  const canvas = document.createElement('canvas');
  canvas.width = orientation === 'portrait' ? 1100 : 1556;
  canvas.height = orientation === 'portrait' ? 1556 : 1100;
  const context = canvas.getContext('2d');
  if (!context) return null;

  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, '#173d58');
  gradient.addColorStop(0.48, '#2085a0');
  gradient.addColorStop(1, '#94d4c5');
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);

  context.fillStyle = 'rgba(255,255,255,.12)';
  context.beginPath();
  context.arc(canvas.width * 0.79, canvas.height * 0.18, canvas.height * 0.14, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = '#f2c85b';
  context.beginPath();
  context.arc(canvas.width * 0.8, canvas.height * 0.2, canvas.height * 0.095, 0, Math.PI * 2);
  context.fill();

  context.fillStyle = '#eaf4ef';
  context.beginPath();
  context.moveTo(0, canvas.height * 0.71);
  context.quadraticCurveTo(canvas.width * 0.27, canvas.height * 0.55, canvas.width * 0.48, canvas.height * 0.72);
  context.quadraticCurveTo(canvas.width * 0.74, canvas.height * 0.89, canvas.width, canvas.height * 0.64);
  context.lineTo(canvas.width, canvas.height);
  context.lineTo(0, canvas.height);
  context.closePath();
  context.fill();

  context.fillStyle = '#183e57';
  context.font = `700 ${Math.round(canvas.width * 0.085)}px Arial, sans-serif`;
  context.textAlign = 'left';
  context.textBaseline = 'middle';
  context.fillText('YOUR', canvas.width * 0.09, canvas.height * 0.43);
  context.fillText('DESIGN', canvas.width * 0.09, canvas.height * 0.53);
  context.fillStyle = '#476674';
  context.font = `600 ${Math.round(canvas.width * 0.026)}px Arial, sans-serif`;
  context.fillText('CUSTOM PRINT PREVIEW', canvas.width * 0.095, canvas.height * 0.94);
  return textureFromCanvas(canvas);
}

function loadArtworkTexture(
  source: string,
  adjustment: MugArtworkAdjustment,
  orientation: BoardOrientation,
): Promise<THREE.CanvasTexture> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = orientation === 'portrait' ? 1200 : 1697;
      canvas.height = orientation === 'portrait' ? 1697 : 1200;
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Unable to create the board artwork preview.'));
        return;
      }

      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * adjustment.zoom;
      const width = image.width * scale;
      const height = image.height * scale;
      const overflowX = Math.max(0, width - canvas.width) / 2;
      const overflowY = Math.max(0, height - canvas.height) / 2;
      const x = (canvas.width - width) / 2 + (adjustment.horizontal / 50) * overflowX;
      const y = (canvas.height - height) / 2 + (adjustment.vertical / 50) * overflowY;
      context.drawImage(image, x, y, width, height);
      resolve(textureFromCanvas(canvas));
    };
    image.onerror = () => reject(new Error('Unable to read the uploaded board artwork.'));
    image.src = source;
  });
}

function makeRoundedTab(width: number, height: number, radius: number) {
  const shape = new THREE.Shape();
  shape.moveTo(-width / 2 + radius, -height / 2);
  shape.lineTo(width / 2 - radius, -height / 2);
  shape.quadraticCurveTo(width / 2, -height / 2, width / 2, -height / 2 + radius);
  shape.lineTo(width / 2, height / 2 - radius);
  shape.quadraticCurveTo(width / 2, height / 2, width / 2 - radius, height / 2);
  shape.lineTo(-width / 2 + radius, height / 2);
  shape.quadraticCurveTo(-width / 2, height / 2, -width / 2, height / 2 - radius);
  shape.lineTo(-width / 2, -height / 2 + radius);
  shape.quadraticCurveTo(-width / 2, -height / 2, -width / 2 + radius, -height / 2);
  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.055,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.01,
    bevelThickness: 0.008,
  });
}

function createHolographicMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uLightDirection: { value: new THREE.Vector3(0, 0, 1) },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDirection;
      varying vec3 vTangentXView;
      varying vec3 vTangentYView;
      void main() {
        vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
        vUv = uv;
        vNormalView = normalize(normalMatrix * normal);
        vViewDirection = normalize(-viewPosition.xyz);
        vTangentXView = normalize(mat3(modelViewMatrix) * vec3(1.0, 0.0, 0.0));
        vTangentYView = normalize(mat3(modelViewMatrix) * vec3(0.0, 1.0, 0.0));
        gl_Position = projectionMatrix * viewPosition;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform vec3 uLightDirection;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDirection;
      varying vec3 vTangentXView;
      varying vec3 vTangentYView;
      vec3 rainbow(float hue) {
        return 0.5 + 0.5 * cos(6.28318 * (hue + vec3(0.0, 0.33, 0.67)));
      }
      float hash(vec2 point) {
        return fract(sin(dot(point, vec2(127.1, 311.7))) * 43758.5453);
      }
      void main() {
        vec3 normal = normalize(vNormalView);
        vec3 viewDirection = normalize(vViewDirection);
        float viewAngle = 1.0 - abs(dot(normal, viewDirection));
        vec3 lightDirection = normalize(uLightDirection);
        float lightFacing = max(dot(normal, lightDirection), 0.0);
        float lightCatch = max(
          pow(lightFacing, 8.0),
          pow(max(dot(normal, normalize(lightDirection + viewDirection)), 0.0), 30.0) * 0.82
        );

        // A softbox-like reflected sweep breaks into curved spectral bands as the board catches the light.
        vec2 lightProjection = vec2(
          dot(lightDirection, normalize(vTangentXView)),
          dot(lightDirection, normalize(vTangentYView))
        );
        vec2 lightAxis = length(lightProjection) > 0.0001
          ? normalize(lightProjection)
          : vec2(1.0, 0.0);
        float lightPath = dot(vUv - 0.5, lightAxis);
        float curve = sin(vUv.y * 7.2 + vUv.x * 3.0 + uTime * 0.11) * 0.045;
        float streakCenter = (lightFacing - 0.7) * 0.22;
        float streak = exp(-pow((lightPath + curve - streakCenter) / 0.2, 2.0));
        float bands = 0.5 + 0.5 * sin(
          (lightPath * 13.0 + curve * 4.0 + lightFacing * 1.8 + uTime * 0.025) * 6.28318
        );
        float hue = fract(vUv.x * 0.76 + vUv.y * 0.18 + lightFacing * 0.38 + curve * 2.0 + uTime * 0.003);
        vec3 color = rainbow(hue) * (0.7 + bands * 0.3);

        // Sparse pinpoint reflections and fine film grain shimmer slowly without flashing.
        vec2 speckGrid = vUv * vec2(72.0, 102.0);
        vec2 speckCell = floor(speckGrid);
        vec2 speckPoint = vec2(hash(speckCell + 1.7), hash(speckCell + 8.3));
        float speckDistance = length(fract(speckGrid) - speckPoint);
        float speck = (1.0 - smoothstep(0.015, 0.055, speckDistance))
          * step(0.975, hash(speckCell + 4.2));

        vec2 glintGrid = vUv * vec2(27.0, 39.0);
        vec2 glintCell = floor(glintGrid);
        vec2 glintPoint = vec2(hash(glintCell + 2.1), hash(glintCell + 6.4));
        float glintDistance = length(fract(glintGrid) - glintPoint);
        float glintSeed = hash(glintCell + 11.9);
        float glint = (1.0 - smoothstep(0.018, 0.07, glintDistance))
          * step(0.992, glintSeed)
          * (0.72 + 0.28 * sin(uTime * 0.75 + glintSeed * 6.28318));

        float reflectedLight = max(lightCatch * streak, lightCatch * 0.12);
        color = mix(color, vec3(1.0), clamp(reflectedLight * 0.45 + glint * 0.32, 0.0, 0.58));
        float alpha = min(uIntensity * (
          0.012
          + lightCatch * (0.1 + streak * (0.26 + bands * 0.14))
          + reflectedLight * 0.16
          + viewAngle * lightCatch * 0.08
          + speck * 0.035
          + glint * 0.46
        ), 0.62);
        gl_FragColor = vec4(color, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createBoard(orientation: BoardOrientation) {
  const width = orientation === 'portrait' ? 2.1 : 2.97;
  const height = orientation === 'portrait' ? 2.97 : 2.1;
  const tabWidth = 0.44;
  const tabHeight = 0.42;
  const group = new THREE.Group();
  const addMesh = (geometry: THREE.BufferGeometry, material: THREE.Material, z = 0, x = 0, y = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  };

  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    metalness: 0,
    roughness: 0.28,
    clearcoat: 0.3,
    clearcoatRoughness: 0.2,
  });
  const pvcBody = addMesh(new THREE.BoxGeometry(width, height, BODY_THICKNESS), bodyMaterial);
  pvcBody.castShadow = true;
  pvcBody.receiveShadow = true;

  const placeholderTexture = createPlaceholderArtwork(orientation);
  const printMaterial = new THREE.MeshPhysicalMaterial({
    map: placeholderTexture ?? undefined,
    color: '#ffffff',
    metalness: 0,
    roughness: 0.34,
    clearcoat: 0.42,
    clearcoatRoughness: 0.18,
    side: THREE.FrontSide,
  });
  if (placeholderTexture) placeholderTexture.colorSpace = THREE.SRGBColorSpace;
  const printWidth = width - PRINT_MARGIN * 2;
  const printHeight = height - PRINT_MARGIN * 2;
  const printSurface = addMesh(
    new THREE.PlaneGeometry(printWidth, printHeight),
    printMaterial,
    BODY_THICKNESS / 2 + 0.002,
  );
  printSurface.castShadow = false;

  const holoMaterial = createHolographicMaterial();
  const holoSurface = addMesh(
    new THREE.PlaneGeometry(printWidth, printHeight),
    holoMaterial,
    BODY_THICKNESS / 2 + 0.003,
  );
  holoSurface.visible = false;

  const backPanel = new THREE.MeshStandardMaterial({ color: '#f1f3f3', roughness: 0.74 });
  const backPanelMesh = addMesh(
    new THREE.PlaneGeometry(width - 0.2, height - 0.2),
    backPanel,
    -BODY_THICKNESS / 2 - 0.001,
  );
  backPanelMesh.rotation.y = Math.PI;
  backPanelMesh.receiveShadow = true;

  const lipMaterial = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.48 });
  const lipDepth = 0.018;
  const lipZ = -BODY_THICKNESS / 2 - lipDepth / 2;
  for (const side of [-1, 1]) {
    const horizontalLip = addMesh(
      new THREE.BoxGeometry(width + 0.015, 0.045, lipDepth),
      lipMaterial,
      lipZ,
      0,
      side * (height / 2 - 0.02),
    );
    horizontalLip.castShadow = true;
    const verticalLip = addMesh(
      new THREE.BoxGeometry(0.045, height - 0.06, lipDepth),
      lipMaterial,
      lipZ,
      side * (width / 2 - 0.02),
    );
    verticalLip.castShadow = true;
  }

  const tabGeometry = makeRoundedTab(tabWidth, tabHeight, 0.07);
  const tab = new THREE.Mesh(tabGeometry, bodyMaterial);
  const tabY = height / 2 - tabHeight / 2;
  tab.position.set(0, tabY, -BODY_THICKNESS / 2 - 0.001);
  tab.rotation.y = Math.PI;
  tab.castShadow = true;
  tab.receiveShadow = true;
  group.add(tab);

  const eyeletY = height / 2 - 0.12;
  const holeGeometry = new THREE.CircleGeometry(0.055, 40);
  const holeMaterial = new THREE.MeshStandardMaterial({ color: '#727c82', roughness: 0.8, side: THREE.DoubleSide });
  const holeBack = addMesh(holeGeometry, holeMaterial, -BODY_THICKNESS / 2 - 0.069, 0, eyeletY);
  holeBack.rotation.y = Math.PI;

  const metalMaterial = new THREE.MeshStandardMaterial({ color: '#bbc4c9', metalness: 0.88, roughness: 0.22 });
  const eyeletGeometry = new THREE.TorusGeometry(0.055, 0.012, 10, 48);
  const eyeletBack = addMesh(eyeletGeometry, metalMaterial, -BODY_THICKNESS / 2 - 0.069, 0, eyeletY);
  eyeletBack.rotation.y = Math.PI;

  return {
    group,
    width,
    height,
    printMaterial,
    holoMaterial,
    holoSurface,
  };
}

function disposeBoardResources(group: THREE.Group) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  group.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    geometries.add(object.geometry);
    const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
    objectMaterials.forEach((material) => {
      materials.add(material);
      const map = (material as THREE.MeshBasicMaterial).map;
      if (map) textures.add(map);
    });
  });
  textures.forEach((texture) => texture.dispose());
  materials.forEach((material) => material.dispose());
  geometries.forEach((geometry) => geometry.dispose());
}

export function InteractiveSintraBoard({
  active,
  renderPreview,
  orientation,
  artwork,
  adjustment,
  holographic,
  holographicIntensity,
  previewCaptureRef,
  onDraggingChange,
}: InteractiveSintraBoardProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const printMaterialRef = useRef<THREE.MeshPhysicalMaterial | null>(null);
  const holoMaterialRef = useRef<THREE.ShaderMaterial | null>(null);
  const holoSurfaceRef = useRef<THREE.Mesh | null>(null);
  const hasInitializedArtworkTextureRef = useRef(false);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const activeRef = useRef(active);
  const targetRef = useRef({ ...INITIAL_ROTATION });
  const invalidatePreviewRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<BoardDrag | null>(null);
  const [isDragging, setIsDragging] = useState(false);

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
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    stage.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60);
    const board = createBoard(orientation);
    const targetHeightScale = 1.9 / board.height;
    board.group.scale.setScalar(targetHeightScale);
    board.group.position.y = 0.03;
    board.group.rotation.set(targetRef.current.x, targetRef.current.y, 0);
    scene.add(board.group);
    printMaterialRef.current = board.printMaterial;
    holoMaterialRef.current = board.holoMaterial;
    holoSurfaceRef.current = board.holoSurface;

    const ambient = new THREE.HemisphereLight('#ffffff', '#c7c8c8', 2.0);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.6);
    keyLight.position.set(-3.8, 5.3, 4.8);
    keyLight.castShadow = true;
    const shadowMapSize = getPreviewShadowMapSize();
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    keyLight.shadow.camera.left = -4;
    keyLight.shadow.camera.right = 4;
    keyLight.shadow.camera.top = 4;
    keyLight.shadow.camera.bottom = -4;
    keyLight.shadow.bias = -0.0003;
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight('#e9f3ff', 1.1);
    fillLight.position.set(4, 2.8, 2);
    scene.add(fillLight);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.ShadowMaterial({ opacity: 0.16 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = board.group.position.y - (board.height / 2 + 0.055) * targetHeightScale;
    floor.receiveShadow = true;
    scene.add(floor);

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

    let scheduler: PreviewRenderScheduler | null = null;
    const resize = () => {
      const { width, height } = stage.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      const previousMugFrameHeight = window.matchMedia('(max-width: 520px)').matches
        ? 220
        : height * 0.6;
      camera.zoom = Math.min(1, previousMugFrameHeight / height);
      camera.position.set(0.04, 0.57, 3.75);
      camera.lookAt(0.04, -0.19, 0);
      camera.updateMatrixWorld();
      const lightDirectionUniform = board.holoMaterial.uniforms.uLightDirection;
      lightDirectionUniform?.value
        .copy(keyLight.position)
        .transformDirection(camera.matrixWorldInverse);
      camera.updateProjectionMatrix();
      const pixelsPerWorldUnit = (height * camera.zoom)
        / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.hypot(3.75, 0.76));
      const widthScale = (width * 0.94) / (pixelsPerWorldUnit * (board.width + 0.22));
      const displayScale = Math.min(targetHeightScale, widthScale);
      board.group.scale.setScalar(displayScale);
      board.group.position.y = 0.03;
      floor.position.y = board.group.position.y - (board.height / 2 + 0.055) * displayScale;
      scheduler?.invalidate();
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    scheduler = createPreviewRenderScheduler(stage, (time) => {
      const deltaX = targetRef.current.x - board.group.rotation.x;
      const deltaY = targetRef.current.y - board.group.rotation.y;
      board.group.rotation.x += deltaX * 0.18;
      board.group.rotation.y += deltaY * 0.18;
      if (Math.abs(deltaX) < 0.001) board.group.rotation.x = targetRef.current.x;
      if (Math.abs(deltaY) < 0.001) board.group.rotation.y = targetRef.current.y;
      const animatingHologram = activeRef.current && board.holoSurface.visible;
      if (animatingHologram) {
        const timeUniform = board.holoMaterial.uniforms.uTime;
        if (timeUniform) timeUniform.value = time * 0.001;
      }
      renderer.render(scene, camera);
      stage.dataset.webgl = 'ready';
      return animatingHologram || Math.abs(deltaX) >= 0.001 || Math.abs(deltaY) >= 0.001;
    });
    invalidatePreviewRef.current = scheduler.invalidate;
    scheduler.invalidate();

    return () => {
      scheduler?.dispose();
      scheduler = null;
      invalidatePreviewRef.current = null;
      resizeObserver.disconnect();
      previewCaptureRef.current = null;
      rendererRef.current = null;
      printMaterialRef.current = null;
      holoMaterialRef.current = null;
      holoSurfaceRef.current = null;
      disposeBoardResources(board.group);
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      disposePreviewRenderer(renderer);
      renderer.domElement.remove();
    };
  }, [orientation, previewCaptureRef, renderPreview]);

  useEffect(() => {
    activeRef.current = active;
    const renderer = rendererRef.current;
    const stage = stageRef.current;
    if (!renderer || !stage) return;
    applyPreviewQuality(renderer, stage, 1.8, active);
    invalidatePreviewRef.current?.();
  }, [active]);

  useEffect(() => {
    const material = printMaterialRef.current;
    if (!material) return;
    if (!hasInitializedArtworkTextureRef.current && !artwork) {
      hasInitializedArtworkTextureRef.current = true;
      return;
    }
    hasInitializedArtworkTextureRef.current = true;

    let cancelled = false;
    let nextTexture: THREE.CanvasTexture | undefined;
    const texturePromise = artwork
      ? loadArtworkTexture(artwork, adjustment, orientation)
      : Promise.resolve(createPlaceholderArtwork(orientation));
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
        previousTexture?.dispose();
        invalidatePreviewRef.current?.();
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (nextTexture && material.map !== nextTexture) nextTexture.dispose();
    };
  }, [active, artwork, adjustment.horizontal, adjustment.vertical, adjustment.zoom, orientation, renderPreview]);

  useEffect(() => {
    const material = holoMaterialRef.current;
    if (!material) return;
    const surface = holoSurfaceRef.current;
    if (surface) surface.visible = Boolean(artwork && holographic);
    const intensityUniform = material.uniforms.uIntensity;
    if (intensityUniform) intensityUniform.value = holographic && artwork ? holographicIntensity / 100 : 0;
    invalidatePreviewRef.current?.();
  }, [artwork, holographic, holographicIntensity, orientation, renderPreview]);

  useEffect(() => {
    invalidatePreviewRef.current?.();
  }, [active]);

  const finishDrag = (pointerId: number, reset = false) => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    onDraggingChange(false);
    if (reset) targetRef.current = { ...INITIAL_ROTATION };
    if (reset) invalidatePreviewRef.current?.();
  };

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
    setIsDragging(true);
    onDraggingChange(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const sensitivity = 0.008;
    targetRef.current.y = drag.startRotationY + (event.clientX - drag.startX) * sensitivity;
    targetRef.current.x = THREE.MathUtils.clamp(
      drag.startRotationX + (event.clientY - drag.startY) * sensitivity,
      -1.25,
      1.25,
    );
    invalidatePreviewRef.current?.();
  };

  return (
    <div
      className="interactive-board"
      data-dragging={isDragging}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishDrag(event.pointerId)}
      onPointerCancel={(event) => finishDrag(event.pointerId, true)}
      onLostPointerCapture={(event) => finishDrag(event.pointerId, true)}
      onKeyDown={(event) => {
        if (!active) return;
        const step = 0.14;
        if (event.key === 'ArrowLeft') targetRef.current.y -= step;
        else if (event.key === 'ArrowRight') targetRef.current.y += step;
        else if (event.key === 'ArrowUp') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x - step, -1.25, 1.25);
        else if (event.key === 'ArrowDown') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x + step, -1.25, 1.25);
        else if (event.key === 'Home' || event.key === 'Escape') targetRef.current = { ...INITIAL_ROTATION };
        else return;
        event.preventDefault();
        invalidatePreviewRef.current?.();
      }}
      role="group"
      aria-label={`Interactive 3D ${orientation} A4 Sintra board. Drag to rotate and view the printed front, white edge, and hardware back. Use arrow keys to rotate.`}
      aria-disabled={!active}
      tabIndex={active ? 0 : -1}
    >
      <div className="interactive-board__stage" ref={stageRef} data-webgl={renderPreview ? 'loading' : 'deferred'} />
      <div className="interactive-board__fallback" aria-hidden="true">
        <img src="/products/sintra-board-a4-stand.jpg" alt="" loading="lazy" decoding="async" />
        <span>3D board preview unavailable in this browser.</span>
      </div>
    </div>
  );
}
