export interface ArtworkPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Fit the complete image inside its printable surface without changing its aspect ratio. */
export function getContainedArtworkPlacement(
  imageWidth: number,
  imageHeight: number,
  surfaceWidth: number,
  surfaceHeight: number,
  zoom = 1,
  horizontal = 0,
  vertical = 0,
): ArtworkPlacement {
  const scale = Math.min(surfaceWidth / imageWidth, surfaceHeight / imageHeight) * zoom;
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  const overflowX = Math.max(0, width - surfaceWidth) / 2;
  const overflowY = Math.max(0, height - surfaceHeight) / 2;
  const unusedX = Math.max(0, surfaceWidth - width) / 4;
  const unusedY = Math.max(0, surfaceHeight - height) / 4;

  return {
    x: (surfaceWidth - width) / 2 + (horizontal / 50) * Math.max(overflowX, unusedX),
    y: (surfaceHeight - height) / 2 + (vertical / 50) * Math.max(overflowY, unusedY),
    width,
    height,
  };
}
