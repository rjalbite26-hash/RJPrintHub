import { useEffect, useRef, useState, type PointerEvent } from 'react';
import * as THREE from 'three';
import type { BambooHairbrushEngraving, BambooHairbrushPlacement } from './BambooHairbrushTypes';
import { applyPreviewQuality, createPreviewRenderScheduler, disposePreviewRenderer, getPreviewShadowMapSize, getPreviewTextureAnisotropy, shouldAntialiasPreview, shouldUseStaticPreview, type PreviewRenderScheduler } from './threePreviewPerformance';

interface InteractiveBambooHairbrushProps {
  active: boolean;
  renderPreview: boolean;
  engraving: BambooHairbrushEngraving;
  previewCaptureRef?: { current: (() => string | undefined) | null };
  onDraggingChange: (dragging: boolean) => void;
}

interface BrushDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startRotationX: number;
  startRotationY: number;
}

type EngravingMaterials = Record<BambooHairbrushPlacement, THREE.MeshBasicMaterial>;
type EngravingMeshes = Record<BambooHairbrushPlacement, THREE.Mesh>;

const BRUSH_TOP = 2.12;
const BRUSH_BOTTOM = -1.98;
const BRUSH_CENTER_Y = (BRUSH_TOP + BRUSH_BOTTOM) / 2;
const HEAD_CENTER_Y = 1;
const INITIAL_ROTATION = { x: -0.14, y: -0.18 };
const INITIAL_ROLL = 0.38;

function brushVariation(row: number, column: number, salt: number) {
  const value = Math.sin((row + 1) * 127.1 + (column + 1) * 311.7 + salt * 74.7) * 43758.5453;
  return value - Math.floor(value);
}

function createPaddleShape() {
  const shape = new THREE.Shape();
  shape.moveTo(0.24, -1.82);
  shape.quadraticCurveTo(0.23, -1.68, 0.2, -1.55);
  shape.quadraticCurveTo(0.165, -1.4, 0.165, -1.25);
  shape.quadraticCurveTo(0.165, -1.1, 0.2, -0.94);
  shape.quadraticCurveTo(0.22, -0.85, 0.23, -0.78);
  shape.bezierCurveTo(0.23, -0.5, 0.28, -0.26, 0.15, -0.08);
  shape.bezierCurveTo(0.34, 0.16, 0.56, 0.47, 0.56, 1);
  shape.bezierCurveTo(0.56, 1.57, 0.31, 2.12, 0, 2.12);
  shape.bezierCurveTo(-0.31, 2.12, -0.56, 1.57, -0.56, 1);
  shape.bezierCurveTo(-0.56, 0.47, -0.34, 0.16, -0.15, -0.08);
  shape.bezierCurveTo(-0.28, -0.26, -0.23, -0.5, -0.23, -0.78);
  shape.quadraticCurveTo(-0.22, -0.85, -0.2, -0.94);
  shape.quadraticCurveTo(-0.165, -1.1, -0.165, -1.25);
  shape.quadraticCurveTo(-0.165, -1.4, -0.2, -1.55);
  shape.quadraticCurveTo(-0.24, -1.68, -0.24, -1.82);
  shape.quadraticCurveTo(-0.24, -1.98, 0, -1.98);
  shape.quadraticCurveTo(0.24, -1.98, 0.24, -1.82);
  shape.closePath();
  return shape;
}

function createOvalShape(centerY: number, radiusX: number, radiusY: number) {
  const shape = new THREE.Shape();
  shape.absellipse(0, centerY, radiusX, radiusY, 0, Math.PI * 2, false, 0);
  return shape;
}

function createBambooTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 1024;
  const context = canvas.getContext('2d');
  if (!context) return new THREE.CanvasTexture(canvas);

  const base = context.createLinearGradient(0, 0, canvas.width, 0);
  base.addColorStop(0, '#b99560');
  base.addColorStop(0.2, '#dfc78d');
  base.addColorStop(0.48, '#ceb477');
  base.addColorStop(0.76, '#e8d39f');
  base.addColorStop(1, '#b8945d');
  context.fillStyle = base;
  context.fillRect(0, 0, canvas.width, canvas.height);

  for (let line = 0; line < 92; line += 1) {
    const x = (line / 91) * canvas.width;
    const phase = line * 1.73;
    const strength = 0.018 + ((line * 17) % 9) * 0.005;
    context.beginPath();
    context.moveTo(x, 0);
    for (let y = 80; y <= canvas.height; y += 80) {
      const drift = Math.sin(y / 117 + phase) * 7 + Math.sin(y / 47 + phase * 0.4) * 2;
      context.lineTo(x + drift, y);
    }
    context.strokeStyle = line % 4 === 0
      ? `rgba(117, 76, 35, ${strength})`
      : `rgba(255, 245, 210, ${strength * 0.78})`;
    context.lineWidth = line % 11 === 0 ? 3 : 1.1;
    context.stroke();
  }

  [
    { x: 212, y: 390, rx: 17, ry: 36 },
    { x: 784, y: 718, rx: 12, ry: 28 },
    { x: 592, y: 166, rx: 10, ry: 24 },
  ].forEach(({ x, y, rx, ry }) => {
    context.beginPath();
    context.ellipse(x, y, rx, ry, -0.08, 0, Math.PI * 2);
    context.strokeStyle = 'rgba(130, 87, 43, 0.13)';
    context.lineWidth = 2;
    context.stroke();
    context.beginPath();
    context.ellipse(x + 2, y + 1, rx * 0.48, ry * 0.54, -0.08, 0, Math.PI * 2);
    context.strokeStyle = 'rgba(255, 244, 212, 0.16)';
    context.lineWidth = 1;
    context.stroke();
  });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = getPreviewTextureAnisotropy();
  return texture;
}

function createEmptyEngravingTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 8;
  canvas.height = 8;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function wrapEngravingText(context: CanvasRenderingContext2D, text: string, maxWidth: number) {
  const lines: string[] = [];
  let line = '';
  for (const character of text) {
    const next = line + character;
    if (line && context.measureText(next).width > maxWidth) {
      lines.push(line.trimEnd());
      line = character.trimStart();
    } else {
      line = next;
    }
  }
  if (line) lines.push(line.trimEnd());
  return lines;
}

function createEngravingTexture(engraving: BambooHairbrushEngraving) {
  const isHead = engraving.placement === 'brush-head';
  const canvas = document.createElement('canvas');
  canvas.height = 1200;
  canvas.width = Math.round(canvas.height * (isHead ? 0.82 / 2 : 0.3 / 0.78));
  const context = canvas.getContext('2d');
  if (!context) return createEmptyEngravingTexture();

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.beginPath();
  if (isHead) context.ellipse(canvas.width / 2, canvas.height / 2, canvas.width * 0.48, canvas.height * 0.48, 0, 0, Math.PI * 2);
  else context.roundRect(8, 8, canvas.width - 16, canvas.height - 16, 38);
  context.clip();

  const text = engraving.text.trim();
  if (text) {
    const landscape = engraving.orientation === 'landscape';
    const maxWidth = (landscape ? canvas.height : canvas.width) * (isHead ? 0.9 : 0.58);
    const maxHeight = (landscape ? canvas.width : canvas.height) * 0.62;
    let effectiveFontSize = engraving.fontSize;
    let lines: string[] = [];
    let lineHeight = effectiveFontSize * 1.15;

    for (let attempt = 0; attempt < 32; attempt += 1) {
      context.font = `${engraving.bold ? '700' : '400'} ${effectiveFontSize}px "${engraving.fontFamily}", sans-serif`;
      // The brush head is a wide, shallow engraving area. Keep it on one
      // horizontal line and reduce the font until the whole string fits.
      lines = isHead ? [text.replace(/\s+/g, ' ')] : wrapEngravingText(context, text, maxWidth);
      lineHeight = effectiveFontSize * 1.15;
      const tallestLine = lines.length * lineHeight;
      const fitsWidth = lines.every((line) => context.measureText(line).width <= maxWidth);
      if (tallestLine <= maxHeight && fitsWidth) break;
      effectiveFontSize *= 0.91;
    }

    context.font = `${engraving.bold ? '700' : '400'} ${effectiveFontSize}px "${engraving.fontFamily}", sans-serif`;
    context.fillStyle = '#15120e';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    const widestLine = Math.max(...lines.map((line) => context.measureText(line).width), 1);
    const textBlockHeight = lines.length * lineHeight;
    const visualTextWidth = landscape ? textBlockHeight : widestLine;
    const visualTextHeight = landscape ? widestLine : textBlockHeight;
    const maxHorizontalOffset = Math.max(0, (canvas.width - visualTextWidth) / 2) * 0.82;
    const maxVerticalOffset = Math.max(0, (canvas.height - visualTextHeight) / 2) * 0.82;
    const centerX = canvas.width / 2 + (engraving.horizontal / 50) * maxHorizontalOffset;
    const centerY = canvas.height / 2 + (engraving.vertical / 50) * maxVerticalOffset;
    context.translate(centerX, centerY);
    // Render the lettering in the brush's local face coordinates. The brush's
    // animated orientation then carries the text with the 3D surface.
    if (landscape) context.rotate(Math.PI / 2);
    context.scale(engraving.flipHorizontal ? -1 : 1, engraving.flipVertical ? -1 : 1);
    const firstLineY = -((lines.length - 1) * lineHeight) / 2;
    lines.forEach((line, index) => {
      context.fillText(line, 0, firstLineY + index * lineHeight, maxWidth);
    });
  }
  context.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = getPreviewTextureAnisotropy();
  return texture;
}

function createEngravingSurface(width: number, height: number, z: number, y: number, back = false, head = false) {
  const material = new THREE.MeshBasicMaterial({
    map: createEmptyEngravingTexture(),
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    toneMapped: false,
  });
  const geometry = new THREE.PlaneGeometry(width, height);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, y, back ? -z : z);
  if (back) mesh.rotation.y = Math.PI;
  if (head) mesh.position.y = HEAD_CENTER_Y;
  return { material, mesh };
}

function createBambooHairbrush() {
  const group = new THREE.Group();
  const paddleGeometry = new THREE.ExtrudeGeometry(createPaddleShape(), {
    depth: 0.18,
    bevelEnabled: true,
    bevelSegments: 5,
    steps: 1,
    bevelSize: 0.026,
    bevelThickness: 0.026,
  });
  paddleGeometry.translate(0, 0, -0.09);
  const woodMaterial = new THREE.MeshPhysicalMaterial({
    color: '#fffaf5',
    map: createBambooTexture(),
    metalness: 0.01,
    roughness: 0.52,
    clearcoat: 0.18,
    clearcoatRoughness: 0.34,
  });
  const paddle = new THREE.Mesh(paddleGeometry, woodMaterial);
  paddle.castShadow = true;
  paddle.receiveShadow = true;
  group.add(paddle);

  const cushionGeometry = new THREE.ExtrudeGeometry(createOvalShape(HEAD_CENTER_Y, 0.5, 1.02), {
    depth: 0.045,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 0.012,
    bevelThickness: 0.012,
  });
  const cushionMaterial = new THREE.MeshPhysicalMaterial({
    color: '#242729',
    metalness: 0.04,
    roughness: 0.76,
    clearcoat: 0.12,
    clearcoatRoughness: 0.52,
  });
  const cushion = new THREE.Mesh(cushionGeometry, cushionMaterial);
  cushion.position.z = 0.055;
  cushion.castShadow = true;
  cushion.receiveShadow = true;
  group.add(cushion);

  const bristlePoints: Array<{ x: number; y: number; height: number; leanX: number; leanY: number; shade: number }> = [];
  for (let row = 0; row < 36; row += 1) {
    const rowY = 0.04 + row * 0.055;
    const stagger = row % 2 === 0 ? -0.01125 : 0.01125;
    for (let column = -9; column <= 9; column += 1) {
      const x = column * 0.045 + stagger + (brushVariation(row, column, 1) - 0.5) * 0.006;
      const y = rowY + (brushVariation(row, column, 2) - 0.5) * 0.007;
      const normalizedX = x / 0.46;
      const normalizedY = (y - HEAD_CENTER_Y) / 1.02;
      if (normalizedX ** 2 + normalizedY ** 2 > 0.92) continue;
      bristlePoints.push({
        x,
        y,
        height: 0.112 + brushVariation(row, column, 3) * 0.038,
        leanX: (brushVariation(row, column, 4) - 0.5) * 0.1,
        leanY: (brushVariation(row, column, 5) - 0.5) * 0.1,
        shade: 0.84 + brushVariation(row, column, 6) * 0.16,
      });
    }
  }

  const bristleGeometry = new THREE.CylinderGeometry(0.005, 0.011, 0.13, 7, 1);
  const bristleMaterial = new THREE.MeshStandardMaterial({ color: '#111315', roughness: 0.42, metalness: 0.02 });
  const bristles = new THREE.InstancedMesh(bristleGeometry, bristleMaterial, bristlePoints.length);
  const tipGeometry = new THREE.SphereGeometry(0.008, 7, 6);
  const tipMaterial = new THREE.MeshStandardMaterial({ color: '#292a28', roughness: 0.38, metalness: 0.04 });
  const bristleTips = new THREE.InstancedMesh(tipGeometry, tipMaterial, bristlePoints.length);
  const dummy = new THREE.Object3D();
  bristlePoints.forEach(({ x, y, height, leanX, leanY, shade }, index) => {
    const axis = new THREE.Vector3(
      Math.sin(leanX) * Math.cos(leanY),
      -Math.sin(leanY),
      Math.cos(leanX) * Math.cos(leanY),
    );
    const rootZ = 0.112;
    dummy.position.set(x + axis.x * height / 2, y + axis.y * height / 2, rootZ + axis.z * height / 2);
    dummy.rotation.set(Math.PI / 2 + leanY, leanX, 0);
    dummy.scale.set(1, height / 0.13, 1);
    dummy.updateMatrix();
    bristles.setMatrixAt(index, dummy.matrix);
    bristles.setColorAt(index, new THREE.Color(shade, shade, shade));
    dummy.position.set(x + axis.x * height, y + axis.y * height, rootZ + axis.z * height);
    dummy.rotation.set(0, 0, 0);
    const tipScale = 0.88 + brushVariation(index, 0, 7) * 0.24;
    dummy.scale.setScalar(tipScale);
    dummy.updateMatrix();
    bristleTips.setMatrixAt(index, dummy.matrix);
  });
  bristles.instanceMatrix.needsUpdate = true;
  if (bristles.instanceColor) bristles.instanceColor.needsUpdate = true;
  bristleTips.instanceMatrix.needsUpdate = true;
  bristles.castShadow = true;
  bristleTips.castShadow = true;
  group.add(bristles, bristleTips);

  const frontHandle = createEngravingSurface(0.3, 0.78, 0.13, -1.14);
  const backHandle = createEngravingSurface(0.3, 0.78, 0.13, -1.14, true);
  const brushHead = createEngravingSurface(0.82, 2, 0.13, HEAD_CENTER_Y, true, true);
  group.add(frontHandle.mesh, backHandle.mesh, brushHead.mesh);

  return {
    group,
    engravingMaterials: {
      'front-handle': frontHandle.material,
      'back-handle': backHandle.material,
      'brush-head': brushHead.material,
    } satisfies EngravingMaterials,
    engravingMeshes: {
      'front-handle': frontHandle.mesh,
      'back-handle': backHandle.mesh,
      'brush-head': brushHead.mesh,
    } satisfies EngravingMeshes,
  };
}

function disposeGroupResources(group: THREE.Group) {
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

export function InteractiveBambooHairbrush({ active, renderPreview, engraving, previewCaptureRef, onDraggingChange }: InteractiveBambooHairbrushProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const engravingMaterialsRef = useRef<EngravingMaterials | null>(null);
  const engravingMeshesRef = useRef<EngravingMeshes | null>(null);
  const hasInitializedEngravingTextureRef = useRef(false);
  const targetRef = useRef({ ...INITIAL_ROTATION, z: INITIAL_ROLL });
  const invalidatePreviewRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<BrushDrag | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    targetRef.current.y = engraving.placement === 'front-handle' ? INITIAL_ROTATION.y : Math.PI + INITIAL_ROTATION.y;
    targetRef.current.x = INITIAL_ROTATION.x;
    invalidatePreviewRef.current?.();
  }, [engraving.placement]);

  useEffect(() => {
    targetRef.current.z = INITIAL_ROLL + (engraving.orientation === 'landscape' ? Math.PI / 2 : 0);
    invalidatePreviewRef.current?.();
  }, [engraving.orientation]);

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
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: shouldAntialiasPreview(), powerPreference: 'high-performance' });
    } catch {
      stage.dataset.webgl = 'unavailable';
      return;
    }

    applyPreviewQuality(renderer, stage, 2.25, active);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = active;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x000000, 0);
    renderer.domElement.setAttribute('aria-hidden', 'true');
    stage.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 80);
    const model = createBambooHairbrush();
    const modelHeight = BRUSH_TOP - BRUSH_BOTTOM;
    const displayScale = 1.9 / modelHeight;
    const isCompactViewport = window.matchMedia('(max-width: 520px)').matches;
    let currentDisplayScale = displayScale * (isCompactViewport ? 0.86 : 1);
    model.group.scale.setScalar(currentDisplayScale);
    model.group.position.y = -0.18 - BRUSH_CENTER_Y * currentDisplayScale;
    model.group.rotation.set(targetRef.current.x, targetRef.current.y, targetRef.current.z);
    engravingMaterialsRef.current = model.engravingMaterials;
    engravingMeshesRef.current = model.engravingMeshes;
    scene.add(model.group);
    model.group.updateMatrixWorld(true);

    scene.add(new THREE.HemisphereLight('#fffaf0', '#73644c', 1.85));
    const keyLight = new THREE.DirectionalLight('#fff8e8', 3.05);
    keyLight.position.set(-3.8, 5.1, 5.2);
    keyLight.castShadow = true;
    const shadowMapSize = getPreviewShadowMapSize();
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    keyLight.shadow.camera.left = -4;
    keyLight.shadow.camera.right = 4;
    keyLight.shadow.camera.top = 5;
    keyLight.shadow.camera.bottom = -4;
    keyLight.shadow.bias = -0.00025;
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight('#f4e6c4', 1.35);
    rimLight.position.set(3.2, 2.8, -3.7);
    scene.add(rimLight);
    const frontFill = new THREE.DirectionalLight('#ffffff', 0.55);
    frontFill.position.set(1.4, -1.4, 4.2);
    scene.add(frontFill);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.ShadowMaterial({ opacity: 0.18 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = new THREE.Box3().setFromObject(model.group).min.y - 0.025 * currentDisplayScale;
    floor.receiveShadow = true;
    scene.add(floor);

    if (previewCaptureRef) {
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
    }

    let scheduler: PreviewRenderScheduler | null = null;
    const resize = () => {
      const { width, height } = stage.getBoundingClientRect();
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      const isCompact = window.matchMedia('(max-width: 520px)').matches;
      currentDisplayScale = displayScale * (isCompact ? 0.86 : 1);
      model.group.scale.setScalar(currentDisplayScale);
      model.group.position.y = -0.18 - BRUSH_CENTER_Y * currentDisplayScale;
      model.group.updateMatrixWorld(true);
      floor.position.y = new THREE.Box3().setFromObject(model.group).min.y - 0.025 * currentDisplayScale;
      const frameHeight = isCompact ? 240 : height * 0.6;
      camera.zoom = Math.min(1, frameHeight / height);
      camera.position.set(0.04, 0.57, 3.75);
      camera.lookAt(0.04, isCompact ? -0.18 : -0.76, 0);
      camera.updateProjectionMatrix();
      scheduler?.invalidate();
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    scheduler = createPreviewRenderScheduler(stage, () => {
      const deltaX = targetRef.current.x - model.group.rotation.x;
      const deltaY = targetRef.current.y - model.group.rotation.y;
      const deltaZ = targetRef.current.z - model.group.rotation.z;
      model.group.rotation.x += deltaX * 0.18;
      model.group.rotation.y += deltaY * 0.18;
      model.group.rotation.z += deltaZ * 0.18;
      if (Math.abs(deltaX) < 0.001) model.group.rotation.x = targetRef.current.x;
      if (Math.abs(deltaY) < 0.001) model.group.rotation.y = targetRef.current.y;
      if (Math.abs(deltaZ) < 0.001) model.group.rotation.z = targetRef.current.z;
      renderer.render(scene, camera);
      stage.dataset.webgl = 'ready';
      return Math.abs(deltaX) >= 0.001 || Math.abs(deltaY) >= 0.001 || Math.abs(deltaZ) >= 0.001;
    });
    invalidatePreviewRef.current = scheduler.invalidate;
    scheduler.invalidate();

    return () => {
      scheduler?.dispose();
      scheduler = null;
      invalidatePreviewRef.current = null;
      resizeObserver.disconnect();
      if (previewCaptureRef) previewCaptureRef.current = null;
      rendererRef.current = null;
      engravingMaterialsRef.current = null;
      engravingMeshesRef.current = null;
      disposeGroupResources(model.group);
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
    applyPreviewQuality(renderer, stage, 2.25, active);
    invalidatePreviewRef.current?.();
  }, [active]);

  useEffect(() => {
    const materials = engravingMaterialsRef.current;
    const meshes = engravingMeshesRef.current;
    if (!materials || !meshes) return;
    if (!hasInitializedEngravingTextureRef.current && !engraving.text.trim()) {
      hasInitializedEngravingTextureRef.current = true;
      return;
    }
    hasInitializedEngravingTextureRef.current = true;

    Object.keys(meshes).forEach((placement) => {
      meshes[placement as BambooHairbrushPlacement].visible =
        placement === engraving.placement && engraving.text.trim().length > 0;
    });

    const texture = createEngravingTexture(engraving);
    const material = materials[engraving.placement];
    const previousTexture = material.map;
    material.map = texture;
    material.needsUpdate = true;
    previousTexture?.dispose();
    invalidatePreviewRef.current?.();
  }, [engraving, renderPreview]);

  const finishDrag = (pointerId: number) => {
    if (dragRef.current?.pointerId !== pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    onDraggingChange(false);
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
    targetRef.current.x = THREE.MathUtils.clamp(drag.startRotationX + (event.clientY - drag.startY) * sensitivity, -1.3, 1.3);
    invalidatePreviewRef.current?.();
  };

  return (
    <div
      className="interactive-bamboo-brush"
      data-dragging={isDragging}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishDrag(event.pointerId)}
      onPointerCancel={(event) => finishDrag(event.pointerId)}
      onLostPointerCapture={(event) => finishDrag(event.pointerId)}
      onKeyDown={(event) => {
        if (!active) return;
        const step = 0.14;
        if (event.key === 'ArrowLeft') targetRef.current.y -= step;
        else if (event.key === 'ArrowRight') targetRef.current.y += step;
        else if (event.key === 'ArrowUp') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x - step, -1.3, 1.3);
        else if (event.key === 'ArrowDown') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x + step, -1.3, 1.3);
        else if (event.key === 'Home' || event.key === 'Escape') {
          targetRef.current = {
            x: INITIAL_ROTATION.x,
            y: engraving.placement === 'front-handle' ? INITIAL_ROTATION.y : Math.PI + INITIAL_ROTATION.y,
            z: INITIAL_ROLL + (engraving.orientation === 'landscape' ? Math.PI / 2 : 0),
          };
        }
        else return;
        event.preventDefault();
        invalidatePreviewRef.current?.();
      }}
      role="group"
      aria-label={`Interactive 3D bamboo hairbrush preview in ${engraving.orientation} orientation. Drag to rotate and inspect the bristled front and engraved wood back; use arrow keys to rotate.`}
      aria-disabled={!active}
      tabIndex={active ? 0 : -1}
    >
      <div className="interactive-bamboo-brush__stage" ref={stageRef} data-webgl={renderPreview ? 'loading' : 'deferred'} />
      <div className="interactive-bamboo-brush__fallback" aria-hidden="true">
        <img src="/products/laser-engraving-hair-brush.jpg" alt="" loading="lazy" decoding="async" />
        <span>3D bamboo hairbrush preview unavailable in this browser.</span>
      </div>
    </div>
  );
}
