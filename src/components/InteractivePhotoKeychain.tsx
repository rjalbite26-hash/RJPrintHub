import { useEffect, useRef, useState, type PointerEvent } from 'react';
import * as THREE from 'three';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { applyPreviewQuality, createPreviewRenderScheduler, disposePreviewRenderer, getPreviewShadowMapSize, getPreviewTextureAnisotropy, shouldAntialiasPreview, shouldUseStaticPreview, type PreviewRenderScheduler } from './threePreviewPerformance';
import { getContainedArtworkPlacement } from './artworkPlacement';

export interface KeychainPreviewCaptureRef {
  current: (() => string | undefined) | null;
}

interface InteractivePhotoKeychainProps {
  active: boolean;
  renderPreview: boolean;
  artwork: string | null;
  adjustment: MugArtworkAdjustment;
  modelVariant?: 'silver-frame' | 'clear-acrylic' | 'acrylic-magnet' | 'flexible-sheet';
  previewCaptureRef: KeychainPreviewCaptureRef;
  onDraggingChange: (dragging: boolean) => void;
}

interface KeychainDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startRotationX: number;
  startRotationY: number;
}

type InsertMaterials = {
  front: THREE.MeshBasicMaterial;
  back?: THREE.MeshBasicMaterial;
};

const BODY_WIDTH = 1.2;
const BODY_HEIGHT = 3;
const INSERT_WIDTH = 1.2 * (2.5 / 3.3);
const INSERT_HEIGHT = 3 * (7.5 / 8.3);
const INITIAL_ROTATION = { x: -0.08, y: -0.12 };
const KEYCHAIN_TOP = 2.52 + 0.49 + 0.032;
const KEYCHAIN_BOTTOM = -BODY_HEIGHT / 2;

function traceRoundedRectangle(path: THREE.Path, width: number, height: number, radius: number, reverse = false) {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const r = Math.min(radius, halfWidth, halfHeight);

  if (!reverse) {
    path.moveTo(-halfWidth + r, -halfHeight);
    path.lineTo(halfWidth - r, -halfHeight);
    path.quadraticCurveTo(halfWidth, -halfHeight, halfWidth, -halfHeight + r);
    path.lineTo(halfWidth, halfHeight - r);
    path.quadraticCurveTo(halfWidth, halfHeight, halfWidth - r, halfHeight);
    path.lineTo(-halfWidth + r, halfHeight);
    path.quadraticCurveTo(-halfWidth, halfHeight, -halfWidth, halfHeight - r);
    path.lineTo(-halfWidth, -halfHeight + r);
    path.quadraticCurveTo(-halfWidth, -halfHeight, -halfWidth + r, -halfHeight);
    return;
  }

  path.moveTo(-halfWidth, -halfHeight + r);
  path.lineTo(-halfWidth, halfHeight - r);
  path.quadraticCurveTo(-halfWidth, halfHeight, -halfWidth + r, halfHeight);
  path.lineTo(halfWidth - r, halfHeight);
  path.quadraticCurveTo(halfWidth, halfHeight, halfWidth, halfHeight - r);
  path.lineTo(halfWidth, -halfHeight + r);
  path.quadraticCurveTo(halfWidth, -halfHeight, halfWidth - r, -halfHeight);
  path.lineTo(-halfWidth + r, -halfHeight);
  path.quadraticCurveTo(-halfWidth, -halfHeight, -halfWidth, -halfHeight + r);
}

function createRoundedExtrusion(width: number, height: number, radius: number, depth: number, bevel: number) {
  const shape = new THREE.Shape();
  traceRoundedRectangle(shape, width, height, radius);
  return new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: bevel,
    bevelThickness: bevel,
  });
}

function createRoundedFrameShape(
  width: number,
  height: number,
  radius: number,
  openingWidth: number,
  openingHeight: number,
  openingRadius: number,
) {
  const shape = new THREE.Shape();
  traceRoundedRectangle(shape, width, height, radius);
  const opening = new THREE.Path();
  traceRoundedRectangle(opening, openingWidth, openingHeight, openingRadius, true);
  shape.holes.push(opening);
  return shape;
}

function drawSmokedGlass(context: CanvasRenderingContext2D, width: number, height: number) {
  context.clearRect(0, 0, width, height);
  context.save();
  context.beginPath();
  context.roundRect(7, 7, width - 14, height - 14, Math.min(width, height) * 0.09);
  context.clip();

  const glass = context.createLinearGradient(0, 0, width, 0);
  glass.addColorStop(0, 'rgba(32, 38, 41, 0.22)');
  glass.addColorStop(0.12, 'rgba(88, 96, 95, 0.17)');
  glass.addColorStop(0.48, 'rgba(131, 138, 135, 0.13)');
  glass.addColorStop(0.78, 'rgba(66, 73, 74, 0.17)');
  glass.addColorStop(1, 'rgba(28, 35, 38, 0.22)');
  context.fillStyle = glass;
  context.fillRect(0, 0, width, height);

  const shading = context.createLinearGradient(0, 0, 0, height);
  shading.addColorStop(0, 'rgba(10, 15, 17, 0.12)');
  shading.addColorStop(0.16, 'rgba(10, 15, 17, 0)');
  shading.addColorStop(0.84, 'rgba(10, 15, 17, 0)');
  shading.addColorStop(1, 'rgba(10, 15, 17, 0.16)');
  context.fillStyle = shading;
  context.fillRect(0, 0, width, height);

  const reflection = context.createLinearGradient(width * 0.14, 0, width * 0.52, 0);
  reflection.addColorStop(0, 'rgba(255, 255, 255, 0)');
  reflection.addColorStop(0.42, 'rgba(255, 255, 255, 0.1)');
  reflection.addColorStop(0.62, 'rgba(255, 255, 255, 0.025)');
  reflection.addColorStop(1, 'rgba(255, 255, 255, 0)');
  context.fillStyle = reflection;
  context.fillRect(0, 0, width, height);

  const lowerGlint = context.createLinearGradient(0, height * 0.82, width, height * 0.98);
  lowerGlint.addColorStop(0, 'rgba(218, 230, 228, 0.025)');
  lowerGlint.addColorStop(0.58, 'rgba(218, 230, 228, 0.1)');
  lowerGlint.addColorStop(1, 'rgba(218, 230, 228, 0.02)');
  context.beginPath();
  context.moveTo(0, height * 0.94);
  context.lineTo(width, height * 0.84);
  context.lineTo(width, height);
  context.lineTo(0, height);
  context.closePath();
  context.fillStyle = lowerGlint;
  context.fill();
  context.restore();
}

function drawFrostedAcrylic(context: CanvasRenderingContext2D, width: number, height: number) {
  context.clearRect(0, 0, width, height);
  context.save();
  context.beginPath();
  context.roundRect(7, 7, width - 14, height - 14, Math.min(width, height) * 0.09);
  context.clip();

  const frost = context.createLinearGradient(0, 0, width, height * 0.18);
  frost.addColorStop(0, 'rgba(250, 251, 255, 0.6)');
  frost.addColorStop(0.52, 'rgba(221, 226, 237, 0.52)');
  frost.addColorStop(1, 'rgba(246, 247, 252, 0.58)');
  context.fillStyle = frost;
  context.fillRect(0, 0, width, height);

  const edgeShade = context.createLinearGradient(0, 0, 0, height);
  edgeShade.addColorStop(0, 'rgba(255, 255, 255, 0.2)');
  edgeShade.addColorStop(0.18, 'rgba(255, 255, 255, 0)');
  edgeShade.addColorStop(0.82, 'rgba(124, 133, 151, 0)');
  edgeShade.addColorStop(1, 'rgba(124, 133, 151, 0.14)');
  context.fillStyle = edgeShade;
  context.fillRect(0, 0, width, height);

  context.beginPath();
  context.roundRect(14, 14, width - 28, height - 28, Math.min(width, height) * 0.075);
  context.strokeStyle = 'rgba(255, 255, 255, 0.3)';
  context.lineWidth = Math.max(4, Math.min(width, height) * 0.008);
  context.stroke();
  context.restore();
}

type InsertAppearance = 'smoked-glass' | 'frosted-acrylic' | 'light-print' | 'matte-black';

function drawEmptyInsert(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  appearance: InsertAppearance,
  cornerRadiusRatio = 0.09,
) {
  if (appearance === 'frosted-acrylic') drawFrostedAcrylic(context, width, height);
  else if (appearance === 'smoked-glass') drawSmokedGlass(context, width, height);
  else if (appearance === 'matte-black') {
    context.clearRect(0, 0, width, height);
    context.save();
    context.beginPath();
    context.roundRect(7, 7, width - 14, height - 14, Math.min(width, height) * cornerRadiusRatio);
    context.clip();
    context.fillStyle = '#111314';
    context.fillRect(0, 0, width, height);
    context.restore();
  } else {
    context.clearRect(0, 0, width, height);
    context.save();
    context.beginPath();
    context.roundRect(7, 7, width - 14, height - 14, Math.min(width, height) * cornerRadiusRatio);
    context.clip();
    const blank = context.createLinearGradient(0, 0, width * 0.28, height);
    blank.addColorStop(0, '#fbfbfc');
    blank.addColorStop(0.52, '#f1f2f4');
    blank.addColorStop(1, '#e6e8eb');
    context.fillStyle = blank;
    context.fillRect(0, 0, width, height);
    const softLight = context.createLinearGradient(0, 0, width, 0);
    softLight.addColorStop(0, 'rgba(255, 255, 255, 0.36)');
    softLight.addColorStop(0.45, 'rgba(255, 255, 255, 0)');
    softLight.addColorStop(1, 'rgba(70, 77, 86, 0.08)');
    context.fillStyle = softLight;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
}

function createEmptyInsertTexture(
  aspectRatio = 2.5 / 7.5,
  appearance: InsertAppearance = 'smoked-glass',
  cornerRadiusRatio = 0.09,
) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(1440 * aspectRatio);
  canvas.height = 1440;
  const context = canvas.getContext('2d');
  if (context) drawEmptyInsert(context, canvas.width, canvas.height, appearance, cornerRadiusRatio);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = getPreviewTextureAnisotropy();
  return texture;
}

function createInsertTexture(
  source: string | null,
  adjustment: MugArtworkAdjustment,
  aspectRatio = 2.5 / 7.5,
  appearance: InsertAppearance = 'smoked-glass',
  cornerRadiusRatio = 0.09,
  fitMode: 'cover' | 'contain-edge-fill' = 'cover',
) {
  return new Promise<THREE.CanvasTexture>((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(1440 * aspectRatio);
    canvas.height = 1440;
    const context = canvas.getContext('2d');
    if (!context) {
      reject(new Error('Unable to create the keychain artwork preview.'));
      return;
    }

    if (!source) {
      drawEmptyInsert(context, canvas.width, canvas.height, appearance, cornerRadiusRatio);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = getPreviewTextureAnisotropy();
      resolve(texture);
      return;
    }

    const image = new Image();
    image.onload = () => {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.save();
      context.beginPath();
      context.roundRect(7, 7, canvas.width - 14, canvas.height - 14, Math.min(canvas.width, canvas.height) * cornerRadiusRatio);
      context.clip();
      if (fitMode === 'contain-edge-fill') {
        // Extend the same photo softly to the edges, then show the complete,
        // undistorted image above it so portrait and landscape art has no bars.
        const coverScale = Math.max(canvas.width / image.width, canvas.height / image.height) * 1.08;
        const coverWidth = image.width * coverScale;
        const coverHeight = image.height * coverScale;
        context.filter = `blur(${Math.max(18, Math.round(canvas.height * 0.02))}px)`;
        context.drawImage(image, (canvas.width - coverWidth) / 2, (canvas.height - coverHeight) / 2, coverWidth, coverHeight);
        context.filter = 'none';
        const placement = getContainedArtworkPlacement(
          image.width,
          image.height,
          canvas.width,
          canvas.height,
          adjustment.zoom,
          adjustment.horizontal,
          adjustment.vertical,
        );
        context.drawImage(image, placement.x, placement.y, placement.width, placement.height);
      } else {
        const scale = Math.max(canvas.width / image.width, canvas.height / image.height) * adjustment.zoom;
        const width = image.width * scale;
        const height = image.height * scale;
        const overflowX = Math.max(0, width - canvas.width) / 2;
        const overflowY = Math.max(0, height - canvas.height) / 2;
        const x = (canvas.width - width) / 2 + (adjustment.horizontal / 50) * overflowX;
        const y = (canvas.height - height) / 2 + (adjustment.vertical / 50) * overflowY;
        context.drawImage(image, x, y, width, height);
      }
      context.restore();
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = getPreviewTextureAnisotropy();
      resolve(texture);
    };
    image.onerror = () => reject(new Error('Unable to read the uploaded keychain artwork.'));
    image.src = source;
  });
}

function addClosedRing(radius: number, y: number, z: number, material: THREE.Material, group: THREE.Group) {
  const geometry = new THREE.TorusGeometry(radius, 0.032, 10, 80);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
}

function makeBacksideTexture(texture: THREE.Texture) {
  const backTexture = texture.clone();
  backTexture.needsUpdate = true;
  return backTexture;
}

function addMetalDisc(
  group: THREE.Group,
  material: THREE.Material,
  x: number,
  y: number,
  z: number,
  radius: number,
  back = false,
) {
  const geometry = new THREE.CylinderGeometry(radius, radius, 0.018, 24);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.rotation.x = Math.PI / 2;
  if (back) mesh.rotation.x = -Math.PI / 2;
  mesh.castShadow = true;
  group.add(mesh);
}

function createKeychain() {
  const group = new THREE.Group();
  const bodyGeometry = new THREE.ExtrudeGeometry(
    createRoundedFrameShape(BODY_WIDTH, BODY_HEIGHT, 0.19, 0.94, 2.73, 0.12),
    {
      depth: 0.12,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.022,
      bevelThickness: 0.022,
    },
  );
  bodyGeometry.translate(0, 0, -0.06);
  const bodyMaterial = new THREE.MeshPhysicalMaterial({
    color: '#282e31',
    metalness: 0.72,
    roughness: 0.3,
    clearcoat: 0.62,
    clearcoatRoughness: 0.24,
  });
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.castShadow = false;
  body.receiveShadow = false;
  group.add(body);

  const frameShape = new THREE.Shape();
  traceRoundedRectangle(frameShape, BODY_WIDTH, BODY_HEIGHT, 0.19);
  const aperture = new THREE.Path();
  traceRoundedRectangle(aperture, 0.975, 2.755, 0.13, true);
  frameShape.holes.push(aperture);
  const frameGeometry = new THREE.ExtrudeGeometry(frameShape, {
    depth: 0.05,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 0.01,
    bevelThickness: 0.01,
  });
  frameGeometry.translate(0, 0, 0.05);
  const frameMaterial = new THREE.MeshPhysicalMaterial({
    color: '#343a3d',
    metalness: 0.82,
    roughness: 0.22,
    clearcoat: 0.85,
    clearcoatRoughness: 0.17,
  });
  const frame = new THREE.Mesh(frameGeometry, frameMaterial);
  frame.castShadow = true;
  frame.receiveShadow = true;
  group.add(frame);

  const insertGeometry = new THREE.PlaneGeometry(INSERT_WIDTH, INSERT_HEIGHT);
  const frontTexture = createEmptyInsertTexture();
  const insertFrontMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: false,
    alphaTest: 0.05,
    side: THREE.FrontSide,
    depthWrite: true,
    map: frontTexture,
  });
  const insertBackMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: false,
    alphaTest: 0.05,
    side: THREE.FrontSide,
    depthWrite: true,
    map: makeBacksideTexture(frontTexture),
  });
  const insertFront = new THREE.Mesh(insertGeometry, insertFrontMaterial);
  insertFront.position.z = 0.075;
  insertFront.renderOrder = 2;
  group.add(insertFront);
  const insertBack = new THREE.Mesh(insertGeometry, insertBackMaterial);
  insertBack.position.z = -0.075;
  insertBack.rotation.y = Math.PI;
  insertBack.renderOrder = 2;
  group.add(insertBack);

  const backPanelGeometry = new THREE.ExtrudeGeometry(
    createRoundedFrameShape(BODY_WIDTH - 0.16, BODY_HEIGHT - 0.16, 0.15, 0.93, 2.72, 0.12),
    {
      depth: 0.01,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.007,
      bevelThickness: 0.007,
    },
  );
  const backPanelMaterial = new THREE.MeshStandardMaterial({ color: '#444b4e', metalness: 0.45, roughness: 0.48 });
  const backPanel = new THREE.Mesh(backPanelGeometry, backPanelMaterial);
  backPanel.rotation.y = Math.PI;
  backPanel.position.z = -0.095;
  backPanel.castShadow = true;
  group.add(backPanel);

  const hardwareMaterial = new THREE.MeshStandardMaterial({
    color: '#c5cdd1',
    metalness: 0.92,
    roughness: 0.19,
  });
  const darkMetalMaterial = new THREE.MeshStandardMaterial({ color: '#22282b', metalness: 0.78, roughness: 0.3 });
  const tabGeometry = createRoundedExtrusion(0.34, 0.28, 0.09, 0.1, 0.018);
  tabGeometry.translate(0, 0, -0.05);
  const tab = new THREE.Mesh(tabGeometry, frameMaterial);
  const tabY = BODY_HEIGHT / 2 + 0.08;
  tab.position.y = tabY;
  tab.castShadow = true;
  group.add(tab);

  const eyeletHole = new THREE.Mesh(new THREE.CircleGeometry(0.075, 32), darkMetalMaterial);
  eyeletHole.position.set(0, tabY + 0.025, 0.059);
  group.add(eyeletHole);
  const tabEyelet = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.018, 10, 36), hardwareMaterial);
  tabEyelet.position.set(0, tabY + 0.025, 0.07);
  tabEyelet.castShadow = true;
  group.add(tabEyelet);
  const eyeletHoleBack = new THREE.Mesh(new THREE.CircleGeometry(0.075, 32), darkMetalMaterial);
  eyeletHoleBack.position.set(0, tabY + 0.025, -0.059);
  eyeletHoleBack.rotation.y = Math.PI;
  group.add(eyeletHoleBack);
  const tabEyeletBack = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.018, 10, 36), hardwareMaterial);
  tabEyeletBack.position.set(0, tabY + 0.025, -0.07);
  tabEyeletBack.rotation.y = Math.PI;
  tabEyeletBack.castShadow = true;
  group.add(tabEyeletBack);

  const connectorUpper = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.022, 10, 36), hardwareMaterial);
  connectorUpper.position.set(0, 1.79, 0.012);
  connectorUpper.rotation.x = -0.16;
  connectorUpper.castShadow = true;
  group.add(connectorUpper);
  const connectorLower = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.02, 10, 36), hardwareMaterial);
  connectorLower.position.set(0, 1.98, -0.012);
  connectorLower.rotation.x = 0.18;
  connectorLower.castShadow = true;
  group.add(connectorLower);

  const ringY = 2.52;
  addClosedRing(0.49, ringY, 0.018, hardwareMaterial, group);
  addClosedRing(0.45, ringY, -0.018, darkMetalMaterial, group);

  const screwMaterial = new THREE.MeshStandardMaterial({ color: '#aab4b9', metalness: 0.9, roughness: 0.24 });
  [-1, 1].forEach((horizontal) => {
    [-1, 1].forEach((vertical) => {
      addMetalDisc(group, screwMaterial, horizontal * 0.48, vertical * 1.31, -0.13, 0.035, true);
    });
  });

  return {
    group,
    insertMaterials: { front: insertFrontMaterial, back: insertBackMaterial },
    insertAspectRatio: 2.5 / 7.5,
    top: KEYCHAIN_TOP,
    bottom: KEYCHAIN_BOTTOM,
  };
}

const CLEAR_BODY_WIDTH = 1;
const CLEAR_BODY_HEIGHT = 6.2 / 3.6;
const CLEAR_INSERT_WIDTH = 3 / 3.6;
const CLEAR_INSERT_HEIGHT = 5 / 3.6;
const CLEAR_KEYCHAIN_BOTTOM = -CLEAR_BODY_HEIGHT / 2;
const CLEAR_RING_Y = 1.42;
const CLEAR_KEYCHAIN_TOP = CLEAR_RING_Y + 0.33 + 0.022;

function createClearAcrylicKeychain() {
  const group = new THREE.Group();
  const acrylicBodyMaterial = new THREE.MeshPhysicalMaterial({
    color: '#e4e9f2',
    metalness: 0.02,
    roughness: 0.19,
    transmission: 0.82,
    thickness: 0.22,
    ior: 1.49,
    clearcoat: 0.96,
    clearcoatRoughness: 0.1,
    transparent: true,
    opacity: 0.34,
    side: THREE.DoubleSide,
  });
  const acrylicRimMaterial = new THREE.MeshPhysicalMaterial({
    color: '#f4f6fc',
    metalness: 0.015,
    roughness: 0.11,
    transmission: 0.9,
    thickness: 0.3,
    ior: 1.49,
    clearcoat: 1,
    clearcoatRoughness: 0.055,
    transparent: true,
    opacity: 0.58,
    side: THREE.DoubleSide,
  });

  const bodyGeometry = createRoundedExtrusion(CLEAR_BODY_WIDTH, CLEAR_BODY_HEIGHT, 0.16, 0.075, 0.016);
  bodyGeometry.translate(0, 0, -0.0375);
  const body = new THREE.Mesh(bodyGeometry, acrylicBodyMaterial);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const borderGeometry = new THREE.ExtrudeGeometry(
    createRoundedFrameShape(CLEAR_BODY_WIDTH, CLEAR_BODY_HEIGHT, 0.16, 0.86, 1.42, 0.13),
    {
      depth: 0.03,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.008,
      bevelThickness: 0.008,
    },
  );
  const frontBorder = new THREE.Mesh(borderGeometry, acrylicRimMaterial);
  frontBorder.position.z = 0.04;
  frontBorder.castShadow = true;
  group.add(frontBorder);
  const backBorder = new THREE.Mesh(borderGeometry, acrylicRimMaterial);
  backBorder.position.z = -0.04;
  backBorder.rotation.y = Math.PI;
  backBorder.castShadow = true;
  group.add(backBorder);

  const innerLipGeometry = new THREE.ExtrudeGeometry(
    createRoundedFrameShape(0.858, 1.418, 0.13, 0.84, 1.4, 0.12),
    {
      depth: 0.006,
      bevelEnabled: true,
      bevelSegments: 3,
      steps: 1,
      bevelSize: 0.002,
      bevelThickness: 0.002,
    },
  );
  const innerFrontLip = new THREE.Mesh(innerLipGeometry, acrylicRimMaterial);
  innerFrontLip.position.z = 0.052;
  innerFrontLip.castShadow = true;
  group.add(innerFrontLip);
  const innerBackLip = new THREE.Mesh(innerLipGeometry, acrylicRimMaterial);
  innerBackLip.position.z = -0.052;
  innerBackLip.rotation.y = Math.PI;
  innerBackLip.castShadow = true;
  group.add(innerBackLip);

  const insertGeometry = new THREE.PlaneGeometry(CLEAR_INSERT_WIDTH, CLEAR_INSERT_HEIGHT);
  const insertAspectRatio = 3 / 5;
  const frontTexture = createEmptyInsertTexture(insertAspectRatio, 'frosted-acrylic');
  const frontMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    map: frontTexture,
    transparent: false,
    alphaTest: 0.05,
    side: THREE.FrontSide,
    depthWrite: true,
  });
  const backMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    map: makeBacksideTexture(frontTexture),
    transparent: false,
    alphaTest: 0.05,
    side: THREE.FrontSide,
    depthWrite: true,
  });
  const frontInsert = new THREE.Mesh(insertGeometry, frontMaterial);
  frontInsert.position.z = 0.018;
  frontInsert.renderOrder = 2;
  group.add(frontInsert);
  const backInsert = new THREE.Mesh(insertGeometry, backMaterial);
  backInsert.position.z = -0.018;
  backInsert.rotation.y = Math.PI;
  backInsert.renderOrder = 2;
  group.add(backInsert);

  const tabGeometry = createRoundedExtrusion(0.28, 0.24, 0.07, 0.08, 0.014);
  tabGeometry.translate(0, 0, -0.04);
  const tabY = CLEAR_BODY_HEIGHT / 2 + 0.055;
  const tab = new THREE.Mesh(tabGeometry, acrylicRimMaterial);
  tab.position.y = tabY;
  tab.castShadow = true;
  group.add(tab);

  const hardwareMaterial = new THREE.MeshStandardMaterial({
    color: '#d3dde1',
    metalness: 0.94,
    roughness: 0.16,
  });
  const eyeletY = tabY + 0.005;
  [0.045, -0.045].forEach((z, index) => {
    const eyelet = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.012, 10, 40), hardwareMaterial);
    eyelet.position.set(0, eyeletY, z);
    if (index === 1) eyelet.rotation.y = Math.PI;
    eyelet.castShadow = true;
    group.add(eyelet);
  });

  const jumpRing = new THREE.Mesh(new THREE.TorusGeometry(0.105, 0.014, 10, 48), hardwareMaterial);
  jumpRing.position.set(0, tabY + 0.17, 0);
  jumpRing.castShadow = true;
  group.add(jumpRing);

  const splitRingFront = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.022, 10, 80), hardwareMaterial);
  splitRingFront.position.set(0, CLEAR_RING_Y, 0.016);
  splitRingFront.castShadow = true;
  splitRingFront.receiveShadow = true;
  group.add(splitRingFront);
  const splitRingBack = new THREE.Mesh(new THREE.TorusGeometry(0.305, 0.014, 8, 80), hardwareMaterial);
  splitRingBack.position.set(0, CLEAR_RING_Y - 0.008, -0.022);
  splitRingBack.castShadow = true;
  group.add(splitRingBack);

  return {
    group,
    insertMaterials: { front: frontMaterial, back: backMaterial },
    insertAspectRatio,
    top: CLEAR_KEYCHAIN_TOP,
    bottom: CLEAR_KEYCHAIN_BOTTOM,
  };
}

const MAGNET_BODY_WIDTH = 2.7;
const MAGNET_BODY_HEIGHT = 3.5;
const MAGNET_PRINT_WIDTH = 2.44;
const MAGNET_PRINT_HEIGHT = 3.24;

function createAcrylicMagnet() {
  const group = new THREE.Group();
  const acrylicBodyMaterial = new THREE.MeshPhysicalMaterial({
    color: '#e9edf5',
    metalness: 0.015,
    roughness: 0.16,
    transmission: 0.86,
    thickness: 0.24,
    ior: 1.49,
    clearcoat: 0.98,
    clearcoatRoughness: 0.08,
    transparent: true,
    opacity: 0.34,
    side: THREE.DoubleSide,
  });
  const acrylicFaceMaterial = new THREE.MeshPhysicalMaterial({
    color: '#f5f7fc',
    metalness: 0.01,
    roughness: 0.1,
    transmission: 0.9,
    thickness: 0.16,
    ior: 1.49,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.45,
    side: THREE.DoubleSide,
  });

  const bodyGeometry = createRoundedExtrusion(MAGNET_BODY_WIDTH, MAGNET_BODY_HEIGHT, 0.19, 0.12, 0.022);
  bodyGeometry.translate(0, 0, -0.06);
  const body = new THREE.Mesh(bodyGeometry, acrylicBodyMaterial);
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  const faceGeometry = createRoundedExtrusion(MAGNET_BODY_WIDTH - 0.04, MAGNET_BODY_HEIGHT - 0.04, 0.17, 0.012, 0.003);
  const frontFace = new THREE.Mesh(faceGeometry, acrylicFaceMaterial);
  frontFace.position.set(0, 0, 0.066);
  frontFace.castShadow = true;
  group.add(frontFace);
  const backFace = new THREE.Mesh(faceGeometry, acrylicFaceMaterial);
  backFace.position.set(0, 0, -0.066);
  backFace.rotation.y = Math.PI;
  backFace.castShadow = true;
  group.add(backFace);

  const borderGeometry = new THREE.ExtrudeGeometry(
    createRoundedFrameShape(MAGNET_BODY_WIDTH, MAGNET_BODY_HEIGHT, 0.19, 2.48, 3.28, 0.15),
    {
      depth: 0.025,
      bevelEnabled: true,
      bevelSegments: 4,
      steps: 1,
      bevelSize: 0.007,
      bevelThickness: 0.007,
    },
  );
  const frontBorder = new THREE.Mesh(borderGeometry, acrylicFaceMaterial);
  frontBorder.position.z = 0.064;
  frontBorder.castShadow = true;
  group.add(frontBorder);

  const printAspectRatio = MAGNET_PRINT_WIDTH / MAGNET_PRINT_HEIGHT;
  const frontTexture = createEmptyInsertTexture(printAspectRatio, 'frosted-acrylic');
  const frontMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    map: frontTexture,
    transparent: false,
    alphaTest: 0.05,
    side: THREE.FrontSide,
    depthWrite: true,
  });
  const printArea = new THREE.Mesh(new THREE.PlaneGeometry(MAGNET_PRINT_WIDTH, MAGNET_PRINT_HEIGHT), frontMaterial);
  printArea.position.z = 0.032;
  printArea.renderOrder = 2;
  group.add(printArea);

  const magneticStripGeometry = createRoundedExtrusion(2.28, 0.2, 0.06, 0.025, 0.006);
  const magneticStripMaterial = new THREE.MeshStandardMaterial({
    color: '#17191b',
    metalness: 0.02,
    roughness: 0.88,
  });
  const magneticStrip = new THREE.Mesh(magneticStripGeometry, magneticStripMaterial);
  magneticStrip.position.set(0, 0, -0.069);
  magneticStrip.rotation.y = Math.PI;
  magneticStrip.castShadow = true;
  group.add(magneticStrip);

  return {
    group,
    insertMaterials: { front: frontMaterial },
    insertAspectRatio: printAspectRatio,
    top: MAGNET_BODY_HEIGHT / 2,
    bottom: -MAGNET_BODY_HEIGHT / 2,
  };
}

const FLEXIBLE_SHEET_WIDTH = 2.7;
const FLEXIBLE_SHEET_HEIGHT = 3.5;
const FLEXIBLE_SHEET_CORNER_RADIUS = 0.19;
const FLEXIBLE_SHEET_CORNER_RATIO = FLEXIBLE_SHEET_CORNER_RADIUS / FLEXIBLE_SHEET_WIDTH;
const FLEXIBLE_SHEET_CURVE = 0.065;

function applyFlexibleSheetCurve(geometry: THREE.BufferGeometry) {
  const positions = geometry.getAttribute('position');
  for (let index = 0; index < positions.count; index += 1) {
    const x = positions.getX(index);
    const y = positions.getY(index);
    const normalizedX = x / (FLEXIBLE_SHEET_WIDTH / 2);
    const normalizedY = y / (FLEXIBLE_SHEET_HEIGHT / 2);
    const curve = FLEXIBLE_SHEET_CURVE * (0.68 * normalizedX ** 2 + 0.32 * normalizedY ** 2);
    positions.setZ(index, positions.getZ(index) + curve);
  }
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
}

function createFlexibleMagneticSheet() {
  const group = new THREE.Group();
  const bodyGeometry = createRoundedExtrusion(
    FLEXIBLE_SHEET_WIDTH,
    FLEXIBLE_SHEET_HEIGHT,
    FLEXIBLE_SHEET_CORNER_RADIUS,
    0.04,
    0.006,
  );
  bodyGeometry.translate(0, 0, -0.02);
  applyFlexibleSheetCurve(bodyGeometry);
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: '#151719',
    metalness: 0.015,
    roughness: 0.91,
  });
  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.castShadow = false;
  body.receiveShadow = false;
  group.add(body);

  const printAspectRatio = FLEXIBLE_SHEET_WIDTH / FLEXIBLE_SHEET_HEIGHT;
  const frontMaterial = new THREE.MeshBasicMaterial({
    color: '#111314',
    // The texture contains an alpha-masked rounded rectangle. Let the curved
    // black body show through its transparent corners instead of drawing the
    // full rectangular plane over the rounded silhouette.
    transparent: true,
    alphaTest: 0.04,
    // Treat the printed artwork as a front-face decal. The curved extrusion's
    // triangulated face can otherwise win the depth test and cover the photo.
    // Keep the alpha mask so the rounded black body remains visible at edges.
    side: THREE.FrontSide,
    depthTest: false,
    depthWrite: false,
  });
  const printSurfaceGeometry = new THREE.PlaneGeometry(
    FLEXIBLE_SHEET_WIDTH,
    FLEXIBLE_SHEET_HEIGHT,
    48,
    64,
  );
  applyFlexibleSheetCurve(printSurfaceGeometry);
  const printSurface = new THREE.Mesh(printSurfaceGeometry, frontMaterial);
  // Keep a small clearance above the beveled front face. The previous near-zero
  // clearance let the body win the depth test and hide the uploaded artwork.
  printSurface.position.z = 0.04;
  printSurface.castShadow = false;
  printSurface.renderOrder = 2;
  group.add(printSurface);

  return {
    group,
    insertMaterials: { front: frontMaterial },
    insertAspectRatio: printAspectRatio,
    top: FLEXIBLE_SHEET_HEIGHT / 2,
    bottom: -FLEXIBLE_SHEET_HEIGHT / 2,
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

export function InteractivePhotoKeychain({
  active,
  renderPreview,
  artwork,
  adjustment,
  modelVariant = 'silver-frame',
  previewCaptureRef,
  onDraggingChange,
}: InteractivePhotoKeychainProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const insertMaterialsRef = useRef<InsertMaterials | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const hasInitializedArtworkTextureRef = useRef(false);
  const targetRef = useRef({ ...INITIAL_ROTATION });
  const invalidatePreviewRef = useRef<(() => void) | null>(null);
  const dragRef = useRef<KeychainDrag | null>(null);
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

    applyPreviewQuality(renderer, stage, 2.25, active);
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
    const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 80);
    const keychain = modelVariant === 'flexible-sheet'
      ? createFlexibleMagneticSheet()
      : modelVariant === 'acrylic-magnet'
        ? createAcrylicMagnet()
        : modelVariant === 'clear-acrylic'
          ? createClearAcrylicKeychain()
          : createKeychain();
    const displayScale = 1.9 / (keychain.top - keychain.bottom);
    keychain.group.scale.setScalar(displayScale);
    keychain.group.position.y = 0.03 - ((keychain.top + keychain.bottom) / 2) * displayScale;
    keychain.group.rotation.set(targetRef.current.x, targetRef.current.y, 0);
    insertMaterialsRef.current = keychain.insertMaterials;
    scene.add(keychain.group);

    scene.add(new THREE.HemisphereLight('#ffffff', '#778184', 2.0));
    const keyLight = new THREE.DirectionalLight('#ffffff', 3.1);
    keyLight.position.set(-3.8, 5.2, 5.5);
    keyLight.castShadow = true;
    const shadowMapSize = getPreviewShadowMapSize();
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
    keyLight.shadow.camera.left = -4;
    keyLight.shadow.camera.right = 4;
    keyLight.shadow.camera.top = 5;
    keyLight.shadow.camera.bottom = -4;
    keyLight.shadow.bias = -0.00025;
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight('#e5f0f4', 1.5);
    rimLight.position.set(3.5, 2.8, -3.8);
    scene.add(rimLight);
    const frontFill = new THREE.DirectionalLight('#ffffff', 0.7);
    frontFill.position.set(1.5, -1.5, 4.5);
    scene.add(frontFill);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(200, 200),
      new THREE.ShadowMaterial({ opacity: 0.18 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = keychain.group.position.y + keychain.bottom * displayScale - 0.045 * displayScale;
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
        ? 240
        : height * 0.6;
      camera.zoom = Math.min(1, previousMugFrameHeight / height);
      camera.position.set(0.04, 0.57, 3.75);
      camera.lookAt(0.04, -0.19, 0);
      camera.updateProjectionMatrix();
      scheduler?.invalidate();
    };
    resize();
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(stage);
    scheduler = createPreviewRenderScheduler(stage, () => {
      const deltaX = targetRef.current.x - keychain.group.rotation.x;
      const deltaY = targetRef.current.y - keychain.group.rotation.y;
      keychain.group.rotation.x += deltaX * 0.18;
      keychain.group.rotation.y += deltaY * 0.18;
      if (Math.abs(deltaX) < 0.001) keychain.group.rotation.x = targetRef.current.x;
      if (Math.abs(deltaY) < 0.001) keychain.group.rotation.y = targetRef.current.y;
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
      previewCaptureRef.current = null;
      rendererRef.current = null;
      insertMaterialsRef.current = null;
      disposeGroupResources(keychain.group);
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      disposePreviewRenderer(renderer);
      renderer.domElement.remove();
    };
  }, [modelVariant, previewCaptureRef, renderPreview]);

  useEffect(() => {
    const renderer = rendererRef.current;
    const stage = stageRef.current;
    if (!renderer || !stage) return;
    applyPreviewQuality(renderer, stage, 2.25, active);
    invalidatePreviewRef.current?.();
  }, [active]);

  useEffect(() => {
    const materials = insertMaterialsRef.current;
    if (!materials) return;
    if (!hasInitializedArtworkTextureRef.current && !artwork) {
      hasInitializedArtworkTextureRef.current = true;
      return;
    }
    hasInitializedArtworkTextureRef.current = true;
    let cancelled = false;
    let nextTexture: THREE.CanvasTexture | undefined;
    let nextBackTexture: THREE.Texture | undefined;

    const aspectRatio = modelVariant === 'flexible-sheet'
      ? FLEXIBLE_SHEET_WIDTH / FLEXIBLE_SHEET_HEIGHT
      : modelVariant === 'acrylic-magnet'
        ? MAGNET_PRINT_WIDTH / MAGNET_PRINT_HEIGHT
        : modelVariant === 'clear-acrylic'
          ? 3 / 5
          : 2.5 / 7.5;
    const appearance: InsertAppearance = modelVariant === 'flexible-sheet'
      ? 'matte-black'
      : modelVariant === 'acrylic-magnet' || modelVariant === 'clear-acrylic'
        ? 'frosted-acrylic'
        : 'smoked-glass';
    const cornerRadiusRatio = modelVariant === 'flexible-sheet' ? FLEXIBLE_SHEET_CORNER_RATIO : 0.09;

    createInsertTexture(
      artwork,
      adjustment,
      aspectRatio,
      appearance,
      cornerRadiusRatio,
      modelVariant === 'flexible-sheet' ? 'contain-edge-fill' : 'cover',
    )
      .then((texture) => {
        nextTexture = texture;
        const backTexture = makeBacksideTexture(texture);
        nextBackTexture = backTexture;
        if (cancelled) {
          texture.dispose();
          backTexture.dispose();
          return;
        }
        const previousFrontTexture = materials.front.map;
        const previousBackTexture = materials.back?.map;
        materials.front.map = texture;
        materials.front.color.set('#ffffff');
        materials.front.needsUpdate = true;
        if (materials.back) {
          materials.back.map = backTexture;
          materials.back.color.set('#ffffff');
          materials.back.needsUpdate = true;
        } else {
          backTexture.dispose();
          nextBackTexture = undefined;
        }
        previousFrontTexture?.dispose();
        if (previousBackTexture && previousBackTexture !== previousFrontTexture) previousBackTexture.dispose();
        invalidatePreviewRef.current?.();
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (nextTexture && materials.front.map !== nextTexture) nextTexture.dispose();
      if (nextBackTexture && materials.back?.map !== nextBackTexture) nextBackTexture.dispose();
    };
  }, [active, artwork, adjustment.horizontal, adjustment.vertical, adjustment.zoom, modelVariant, renderPreview]);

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
      -1.35,
      1.35,
    );
    invalidatePreviewRef.current?.();
  };

  return (
    <div
      className={`interactive-keychain${modelVariant === 'flexible-sheet' ? ' interactive-magnetic-sheet' : ''}`}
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
        else if (event.key === 'ArrowUp') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x - step, -1.35, 1.35);
        else if (event.key === 'ArrowDown') targetRef.current.x = THREE.MathUtils.clamp(targetRef.current.x + step, -1.35, 1.35);
        else if (event.key === 'Home' || event.key === 'Escape') targetRef.current = { ...INITIAL_ROTATION };
        else return;
        event.preventDefault();
        invalidatePreviewRef.current?.();
      }}
      role="group"
      aria-label={modelVariant === 'flexible-sheet'
        ? 'Interactive 3D flexible magnetic sheet preview. Drag to rotate and inspect the matte black front and magnetic back; use arrow keys to rotate.'
        : modelVariant === 'acrylic-magnet'
          ? 'Interactive 3D clear acrylic magnet preview. Drag to rotate and inspect the full-color front, clear edges, and black magnetic back; use arrow keys to rotate.'
        : modelVariant === 'clear-acrylic'
          ? 'Interactive 3D clear acrylic photo keychain preview. Drag to rotate and inspect the front, clear edges, and back; use arrow keys to rotate.'
          : 'Interactive 3D photo keychain preview. Drag to rotate and inspect the front, frame edge, and back; use arrow keys to rotate.'}
      aria-disabled={!active}
      tabIndex={active ? 0 : -1}
    >
      <div className="interactive-keychain__stage" ref={stageRef} data-webgl={renderPreview ? 'loading' : 'deferred'} />
      <div className="interactive-keychain__fallback" aria-hidden="true">
        <img
          src={modelVariant === 'flexible-sheet' || modelVariant === 'acrylic-magnet' ? '/services/refrigerator-magnets.jpg' : '/services/custom-keychains.jpg'}
          alt=""
          loading="lazy"
          decoding="async"
        />
        {modelVariant === 'flexible-sheet'
          ? '3D flexible magnetic sheet preview unavailable in this browser.'
          : modelVariant === 'acrylic-magnet'
            ? '3D clear acrylic magnet preview unavailable in this browser.'
            : modelVariant === 'clear-acrylic'
              ? '3D clear acrylic keychain preview unavailable in this browser.'
              : '3D keychain preview unavailable in this browser.'}
      </div>
    </div>
  );
}
