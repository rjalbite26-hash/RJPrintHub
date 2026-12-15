import { describe, expect, it } from 'vitest';
import { getContainedArtworkPlacement } from '../components/artworkPlacement';

describe('flexible magnet artwork placement', () => {
  const surfaceWidth = 1110;
  const surfaceHeight = 1440;

  it('keeps a portrait photo complete and proportional on the magnet face', () => {
    const placement = getContainedArtworkPlacement(600, 900, surfaceWidth, surfaceHeight);

    expect(placement.x).toBeGreaterThanOrEqual(0);
    expect(placement.y).toBeGreaterThanOrEqual(0);
    expect(placement.x + placement.width).toBeLessThanOrEqual(surfaceWidth);
    expect(placement.y + placement.height).toBeLessThanOrEqual(surfaceHeight);
    expect(placement.width / placement.height).toBeCloseTo(600 / 900);
  });

  it('keeps a landscape photo complete and proportional on the magnet face', () => {
    const placement = getContainedArtworkPlacement(1600, 900, surfaceWidth, surfaceHeight);

    expect(placement.x).toBeGreaterThanOrEqual(0);
    expect(placement.y).toBeGreaterThanOrEqual(0);
    expect(placement.x + placement.width).toBeLessThanOrEqual(surfaceWidth);
    expect(placement.y + placement.height).toBeLessThanOrEqual(surfaceHeight);
    expect(placement.width / placement.height).toBeCloseTo(1600 / 900);
  });
});
