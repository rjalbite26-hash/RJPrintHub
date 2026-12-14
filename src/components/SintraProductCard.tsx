import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { BoardOrientation, BoardPreviewCaptureRef } from './InteractiveSintraBoard';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { SintraArtworkControls } from './SintraArtworkControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveSintraBoard = () => import('./InteractiveSintraBoard').then((module) => ({ default: module.InteractiveSintraBoard }));
let interactiveSintraBoardModule: ReturnType<typeof importInteractiveSintraBoard> | undefined;
const loadInteractiveSintraBoard = () => (interactiveSintraBoardModule ??= importInteractiveSintraBoard());
const InteractiveSintraBoard = lazy(loadInteractiveSintraBoard);

interface SintraProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const DEFAULT_ADJUSTMENT: MugArtworkAdjustment = { horizontal: 0, vertical: 0, zoom: 1 };

export function SintraProductCard({ active, renderPreview, preloadPreview, onDraggingChange, onRequest, requestButtonLabel }: SintraProductCardProps) {
  const [orientation, setOrientation] = useState<BoardOrientation>('portrait');
  const [artwork, setArtwork] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState(DEFAULT_ADJUSTMENT);
  const [holographic, setHolographic] = useState(false);
  const [holographicIntensity, setHolographicIntensity] = useState(45);
  const previewCaptureRef = useRef<BoardPreviewCaptureRef['current']>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveSintraBoard);
  const dimensions = orientation === 'portrait' ? '210 × 297 mm' : '297 × 210 mm';
  const orientationLabel = orientation === 'portrait' ? 'Portrait' : 'Landscape';

  const requestBoard = () => {
    const preview = previewCaptureRef.current?.();
    const artworkDetails = artwork
      ? `Uploaded artwork preview attached. Image position: horizontal ${adjustment.horizontal}, vertical ${adjustment.vertical}; zoom ${adjustment.zoom.toFixed(2)}×.`
      : 'No custom artwork uploaded; the sample preview is for reference.';

    onRequest({
      text: `A4 Sintra board — ₱200 each\n${dimensions} · ${orientationLabel}\nSolid white PVC · White edges.\n${artworkDetails}\nShowcase artwork is a preview and will be confirmed with the shop before printing.`,
      imageDataUrl: preview ?? artwork ?? undefined,
      quantity: 1,
      serviceNames: ['Sintra Board'],
    });
  };

  return (
    <article className="sintra-product-card" aria-label="Custom A4 Sintra board product card">
      <div className="sintra-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/products/sintra-board-a4-stand.jpg" fallbackOnlyOnError />}>
            <InteractiveSintraBoard
              active={active}
              renderPreview={renderPreview}
              orientation={orientation}
              artwork={artwork}
              adjustment={adjustment}
              holographic={holographic}
              holographicIntensity={holographicIntensity}
              previewCaptureRef={previewCaptureRef}
              onDraggingChange={onDraggingChange}
            />
          </Suspense>
        ) : (
          <ThreePreviewPlaceholder loading={renderPreview && (previewStatus === 'idle' || previewStatus === 'loading')} error={previewStatus === 'error'} imageSrc="/products/sintra-board-a4-stand.jpg" fallbackOnlyOnError />
        )}
        <span className="mug-product-card__drag-hint" aria-hidden="true">
          Drag to rotate
        </span>

        <div className="sintra-product-card__details mug-product-card__details">
          <div className="mug-product-card__heading-row">
            <div className="mug-product-card__title-wrap">
              <h2>A4 Sintra board.</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱200</p>
          </div>

          <p className="sintra-product-card__dimensions">{dimensions} · {orientationLabel}</p>
          <p className="sintra-product-card__material">Solid white PVC · White edges.</p>

          <div className="sintra-product-card__orientation" role="group" aria-label="Board orientation">
            <span>Orientation</span>
            <button
              type="button"
              className={orientation === 'portrait' ? 'is-selected' : ''}
              onClick={() => setOrientation('portrait')}
              disabled={!active}
              aria-pressed={orientation === 'portrait'}
              aria-label="Portrait, 210 by 297 millimeters"
            >
              Portrait
            </button>
            <button
              type="button"
              className={orientation === 'landscape' ? 'is-selected' : ''}
              onClick={() => setOrientation('landscape')}
              disabled={!active}
              aria-pressed={orientation === 'landscape'}
              aria-label="Landscape, 297 by 210 millimeters"
            >
              Landscape
            </button>
          </div>

          <div className="mug-product-card__actions">
            <SintraArtworkControls
              active={active}
              artwork={artwork}
              adjustment={adjustment}
              holographic={holographic}
              holographicIntensity={holographicIntensity}
              onArtworkChange={setArtwork}
              onAdjustmentChange={setAdjustment}
              onHolographicChange={setHolographic}
              onHolographicIntensityChange={setHolographicIntensity}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestBoard}
              disabled={!active}
              aria-label="Request this Sintra board"
            >
              <span>{requestButtonLabel}</span>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
          <p className="mug-product-card__preview-note">Artwork and finish are previews and will be confirmed with the shop before printing.</p>
        </div>
      </div>
    </article>
  );
}
