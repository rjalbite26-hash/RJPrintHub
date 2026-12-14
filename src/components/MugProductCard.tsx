import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { MugPreviewCaptureRef } from './InteractiveMug';
import { MugArtworkControls, type MugArtworkAdjustment } from './MugArtworkControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveMug = async () => {
  const module = await import('./InteractiveMug');
  void module.preloadInteractiveMugAssets().catch(() => undefined);
  return { default: module.InteractiveMug };
};
let interactiveMugModule: ReturnType<typeof importInteractiveMug> | undefined;
const loadInteractiveMug = () => (interactiveMugModule ??= importInteractiveMug());
const InteractiveMug = lazy(loadInteractiveMug);

interface MugProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const DEFAULT_ADJUSTMENT: MugArtworkAdjustment = { horizontal: 0, vertical: 0, zoom: 1 };

export function MugProductCard({ active, renderPreview, preloadPreview, onDraggingChange, onRequest, requestButtonLabel }: MugProductCardProps) {
  const [artwork, setArtwork] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState(DEFAULT_ADJUSTMENT);
  const previewCaptureRef = useRef<MugPreviewCaptureRef['current']>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveMug);

  const requestMug = () => {
    const preview = previewCaptureRef.current?.();
    const artworkNote = artwork
      ? 'A custom artwork preview is attached. Please confirm the final print before production.'
      : 'The mug preview shows the sample artwork. Please confirm or replace it with your custom artwork before production.';

    onRequest({
      text: `Quaff Mug - Customize — ₱120 each\n8 cm diameter · 9.5 cm tall\n20 × 8 cm curved wrap print area\n${artworkNote}`,
      imageDataUrl: preview ?? artwork ?? undefined,
      quantity: 1,
      serviceNames: ['Quaff Mug - Customize'],
    });
  };

  return (
    <article className="mug-product-card" aria-label="Quaff Mug - Customize product card">
      <div className="mug-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/products/mug-no-box.png" fallbackOnlyOnError />}>
            <InteractiveMug
              active={active}
              renderPreview={renderPreview}
              artwork={artwork}
              adjustment={adjustment}
              previewCaptureRef={previewCaptureRef}
              onDraggingChange={onDraggingChange}
            />
          </Suspense>
        ) : (
          <ThreePreviewPlaceholder loading={renderPreview && (previewStatus === 'idle' || previewStatus === 'loading')} error={previewStatus === 'error'} imageSrc="/products/mug-no-box.png" fallbackOnlyOnError />
        )}
        <span className="mug-product-card__drag-hint" aria-hidden="true">
          Drag to rotate
        </span>
        <div className="mug-product-card__details">
          <div className="mug-product-card__heading-row">
            <div className="mug-product-card__title-wrap">
              <h2>Quaff Mug - Customize</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱120</p>
          </div>

          <div className="mug-product-card__specs">
            <p>8 cm diameter · 9.5 cm tall</p>
            <p>20 × 8 cm curved wrap print area</p>
          </div>

          <div className="mug-product-card__actions">
            <MugArtworkControls
              active={active}
              artwork={artwork}
              adjustment={adjustment}
              onArtworkChange={setArtwork}
              onAdjustmentChange={setAdjustment}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestMug}
              disabled={!active}
            >
              <span>{requestButtonLabel}</span>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
          <p className="mug-product-card__preview-note">Artwork is a preview and will be confirmed with the shop before printing.</p>
        </div>
      </div>
    </article>
  );
}
