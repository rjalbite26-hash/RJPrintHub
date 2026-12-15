export type BambooHairbrushPlacement = 'front-handle' | 'back-handle' | 'brush-head';
export type BambooHairbrushOrientation = 'portrait' | 'landscape';

export interface BambooHairbrushEngraving {
  text: string;
  placement: BambooHairbrushPlacement;
  orientation: BambooHairbrushOrientation;
  fontFamily: string;
  fontSize: number;
  horizontal: number;
  vertical: number;
  bold: boolean;
  flipHorizontal: boolean;
  flipVertical: boolean;
}
