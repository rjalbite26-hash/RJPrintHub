import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { KeychainPreviewCaptureRef } from './InteractiveFlexibleMagneticSheet';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { KeychainArtworkControls } from './KeychainArtworkControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveFlexibleMagneticSheet = () => import('./InteractiveFlexibleMagneticSheet').then((module) => ({ default: module.InteractiveFlexibleMagneticSheet }));
let interactiveFlexibleMagneticSheetModule: ReturnType<typeof importInteractiveFlexibleMagneticSheet> | undefined;
const loadInteractiveFlexibleMagneticSheet = () => (interactiveFlexibleMagneticSheetModule ??= importInteractiveFlexibleMagneticSheet());
const InteractiveFlexibleMagneticSheet = lazy(loadInteractiveFlexibleMagneticSheet);

interface FlexibleMagneticSheetProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const DEFAULT_ADJUSTMENT: MugArtworkAdjustment = { horizontal: 0, vertical: 0, zoom: 1 };

export function FlexibleMagneticSheetProductCard({
  active,
  renderPreview,
  preloadPreview,
  onDraggingChange,
  onRequest,
  requestButtonLabel,
}: FlexibleMagneticSheetProductCardProps) {
  const [artwork, setArtwork] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState(DEFAULT_ADJUSTMENT);
  const previewCaptureRef = useRef<KeychainPreviewCaptureRef['current']>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveFlexibleMagneticSheet);

  const requestMagneticSheet = () => {
    const preview = previewCaptureRef.current?.();
    const artworkNote = artwork
      ? 'A custom artwork preview is attached. Please confirm the final print before production.'
      : 'No showcase artwork preview was uploaded.';
    onRequest({
      text: `Flexible magnetic sheet — ₱35 each\n2.7 × 3.5 in · rounded corners.\nThin matte black magnetic surface.\n${artworkNote}\nPlease provide or confirm final print artwork with the shop.`,
      imageDataUrl: preview ?? artwork ?? undefined,
      quantity: 1,
      serviceNames: ['Refrigerator Magnets'],
    });
  };

  return (
    <article className="keychain-product-card flexible-magnetic-sheet-product-card" aria-label="Flexible magnetic sheet product card">
      <div className="keychain-product-card__preview-wrap flexible-magnetic-sheet-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/services/refrigerator-magnets.jpg" fallbackOnlyOnError />}>
            <InteractiveFlexibleMagneticSheet
              active={active}
              renderPreview={renderPreview}
              artwork={artwork}
              adjustment={adjustment}
              previewCaptureRef={previewCaptureRef}
              onDraggingChange={onDraggingChange}
            />
          </Suspense>
        ) : <ThreePreviewPlaceholder loading={renderPreview && (previewStatus === 'idle' || previewStatus === 'loading')} error={previewStatus === 'error'} imageSrc="/services/refrigerator-magnets.jpg" fallbackOnlyOnError />}
        <span className="mug-product-card__drag-hint" aria-hidden="true">
          Drag to rotate
        </span>

        <div className="keychain-product-card__details mug-product-card__details">
          <div className="mug-product-card__heading-row">
            <div className="mug-product-card__title-wrap">
              <h2>Flexible magnetic sheet.</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱35</p>
          </div>

          <p className="keychain-product-card__specs">2.7 × 3.5 in · rounded corners.</p>
          <p className="keychain-product-card__specs">Thin matte black magnetic surface.</p>

          <div className="mug-product-card__actions">
            <KeychainArtworkControls
              active={active}
              artwork={artwork}
              adjustment={adjustment}
              itemLabel="flexible magnetic sheet"
              artworkSummaryLabel="Curved edge-to-edge preview"
              emptyInsertDescription="the neutral blank print surface"
              onArtworkChange={setArtwork}
              onAdjustmentChange={setAdjustment}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestMagneticSheet}
              disabled={!active}
              aria-label="Request a flexible magnetic sheet"
            >
              <span>{requestButtonLabel}</span>
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          </div>
          <p className="mug-product-card__preview-note">Showcase artwork is temporary; confirm final artwork with the shop.</p>
        </div>
      </div>
    </article>
  );
}
