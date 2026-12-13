import { lazy, Suspense, useState } from 'react';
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
  fontFamily: 'Arial',
  fontSize: 440,
  horizontal: 0,
  vertical: 0,
};

const PLACEMENT_LABELS: Record<BambooHairbrushPlacement, string> = {
  'front-handle': 'Front handle',
  'back-handle': 'Back handle',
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
  const previewStatus = useDeferredPreview(active && renderPreview, preloadPreview, loadInteractiveBambooHairbrush);

  const handleAdjustingChange = (adjusting: boolean) => {
    setIsAdjusting(adjusting);
    onAdjustingChange(adjusting);
  };

  const requestHairbrush = () => {
    onRequest({
      text: `Custom bamboo hairbrush — ₱150 each\nPersonalized laser engraving · Made to make it yours.\nEngraving text: ${engraving.text.trim() || '(none)'}\nPlacement: ${PLACEMENT_LABELS[engraving.placement]}\nFont family: ${engraving.fontFamily}\nFont size: ${engraving.fontSize} px\nPosition: horizontal ${engraving.horizontal}, vertical ${engraving.vertical}.`,
      quantity: 1,
      serviceNames: ['Laser Engraving'],
    });
  };

  return (
    <article className="keychain-product-card bamboo-hairbrush-product-card" aria-label="Custom bamboo hairbrush product card">
      <div className="keychain-product-card__preview-wrap bamboo-hairbrush-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/products/laser-engraving-hair-brush.jpg" />}>
            <InteractiveBambooHairbrush active={active} renderPreview={renderPreview} engraving={engraving} onDraggingChange={onDraggingChange} />
          </Suspense>
        ) : (
          <ThreePreviewPlaceholder loading={previewStatus === 'loading'} error={previewStatus === 'error'} imageSrc="/products/laser-engraving-hair-brush.jpg" />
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
