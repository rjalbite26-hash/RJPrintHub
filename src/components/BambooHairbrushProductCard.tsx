import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { BambooHairbrushEngravingControls } from './BambooHairbrushEngravingControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { BambooHairbrushEngraving, BambooHairbrushPlacement } from './BambooHairbrushTypes';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveBambooHairbrush = () => import('./InteractiveBambooHairbrush').then((module) => ({ default: module.InteractiveBambooHairbrush }));
let interactiveBambooHairbrushModule: ReturnType<typeof importInteractiveBambooHairbrush> | undefined;
const loadInteractiveBambooHairbrush = () => (interactiveBambooHairbrushModule ??= importInteractiveBambooHairbrush());
const InteractiveBambooHairbrush = lazy(loadInteractiveBambooHairbrush);

interface BambooHairbrushProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onAdjustingChange: (adjusting: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const INITIAL_ENGRAVING: BambooHairbrushEngraving = {
  text: '',
  placement: 'front-handle',
  orientation: 'portrait',
  fontFamily: 'Arial',
  fontSize: 440,
  horizontal: 0,
  vertical: 0,
  bold: false,
  flipHorizontal: false,
  flipVertical: false,
};

const PLACEMENT_LABELS: Record<BambooHairbrushPlacement, string> = {
  'front-handle': 'Handle (front)',
  'back-handle': 'Handle',
  'brush-head': 'Brush head',
};

export function BambooHairbrushProductCard({
  active,
  renderPreview,
  preloadPreview,
  onDraggingChange,
  onAdjustingChange,
  onRequest,
  requestButtonLabel,
}: BambooHairbrushProductCardProps) {
  const [engraving, setEngraving] = useState(INITIAL_ENGRAVING);
  const [customizationOpen, setCustomizationOpen] = useState(false);
  const [isAdjusting, setIsAdjusting] = useState(false);
  const previewCaptureRef = useRef<(() => string | undefined) | null>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveBambooHairbrush);

  const handleAdjustingChange = (adjusting: boolean) => {
    setIsAdjusting(adjusting);
    onAdjustingChange(adjusting);
  };

  const requestHairbrush = () => {
    const preview = previewCaptureRef.current?.();
    const orderFieldAnswers = [
      { key: 'bambooEngravingText', label: 'Engraving text', value: engraving.text.trim() || '(none)' },
      { key: 'bambooEngravingOrientation', label: 'Engraving orientation', value: engraving.orientation === 'landscape' ? 'Landscape' : 'Portrait' },
      { key: 'bambooEngravingPlacement', label: 'Engraving placement', value: PLACEMENT_LABELS[engraving.placement] },
      { key: 'bambooEngravingFontFamily', label: 'Engraving font family', value: engraving.fontFamily },
      { key: 'bambooEngravingFontSize', label: 'Engraving font size', value: `${engraving.fontSize} px` },
      { key: 'bambooEngravingBold', label: 'Bold engraving', value: engraving.bold ? 'Yes' : 'No' },
      { key: 'bambooEngravingHorizontalPosition', label: 'Engraving left/right position', value: String(engraving.horizontal) },
      { key: 'bambooEngravingVerticalPosition', label: 'Engraving up/down position', value: String(engraving.vertical) },
      { key: 'bambooEngravingFlipHorizontal', label: 'Flip engraving horizontally', value: engraving.flipHorizontal ? 'Yes' : 'No' },
      { key: 'bambooEngravingFlipVertical', label: 'Flip engraving vertically', value: engraving.flipVertical ? 'Yes' : 'No' },
    ];
    onRequest({
      text: `Custom bamboo hairbrush — ₱150 each\nPersonalized laser engraving · Made to make it yours.\n${orderFieldAnswers.map((answer) => `${answer.label}: ${answer.value}`).join('\n')}.`,
      imageDataUrl: preview ?? undefined,
      quantity: 1,
      serviceNames: ['Laser Engraving'],
      orderFieldAnswers,
    });
  };

  return (
    <article className={`keychain-product-card bamboo-hairbrush-product-card${customizationOpen ? ' is-customizing' : ''}`} aria-label="Custom bamboo hairbrush product card">
      <div className="keychain-product-card__preview-wrap bamboo-hairbrush-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/products/laser-engraving-hair-brush.jpg" fallbackOnlyOnError />}>
            <InteractiveBambooHairbrush active={active} renderPreview={renderPreview} engraving={engraving} previewCaptureRef={previewCaptureRef} onDraggingChange={onDraggingChange} />
          </Suspense>
        ) : (
          <ThreePreviewPlaceholder loading={renderPreview && (previewStatus === 'idle' || previewStatus === 'loading')} error={previewStatus === 'error'} imageSrc="/products/laser-engraving-hair-brush.jpg" fallbackOnlyOnError />
        )}
        <span className="mug-product-card__drag-hint" aria-hidden="true">Drag to rotate</span>

        <div className="keychain-product-card__details bamboo-hairbrush-product-card__details mug-product-card__details">
          <div className="mug-product-card__heading-row">
            <div className="mug-product-card__title-wrap">
              <h2>Custom bamboo hairbrush.</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱150</p>
          </div>

          <p className="keychain-product-card__specs">Personalized laser engraving.</p>
          <p className="keychain-product-card__specs">Made to make it yours.</p>

          <div className="bamboo-hairbrush-product-card__actions">
            <BambooHairbrushEngravingControls
              active={active}
              isOpen={customizationOpen}
              engraving={engraving}
              onOpenChange={setCustomizationOpen}
              onEngravingChange={setEngraving}
              onAdjustingChange={handleAdjustingChange}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestHairbrush}
              disabled={!active || isAdjusting}
              aria-label="Request a custom bamboo hairbrush"
            >
              <span>{requestButtonLabel}</span>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
          <p className="mug-product-card__preview-note">Engraving placement and text will be confirmed with the shop.</p>
        </div>
      </div>
    </article>
  );
}
