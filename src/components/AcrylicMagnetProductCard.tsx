import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { KeychainPreviewCaptureRef } from './InteractiveAcrylicMagnet';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { KeychainArtworkControls } from './KeychainArtworkControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveAcrylicMagnet = () => import('./InteractiveAcrylicMagnet').then((module) => ({ default: module.InteractiveAcrylicMagnet }));
let interactiveAcrylicMagnetModule: ReturnType<typeof importInteractiveAcrylicMagnet> | undefined;
const loadInteractiveAcrylicMagnet = () => (interactiveAcrylicMagnetModule ??= importInteractiveAcrylicMagnet());
const InteractiveAcrylicMagnet = lazy(loadInteractiveAcrylicMagnet);

interface AcrylicMagnetProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const DEFAULT_ADJUSTMENT: MugArtworkAdjustment = { horizontal: 0, vertical: 0, zoom: 1 };

export function AcrylicMagnetProductCard({ active, renderPreview, preloadPreview, onDraggingChange, onRequest, requestButtonLabel }: AcrylicMagnetProductCardProps) {
  const [artwork, setArtwork] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState(DEFAULT_ADJUSTMENT);
  const previewCaptureRef = useRef<KeychainPreviewCaptureRef['current']>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveAcrylicMagnet);

  const requestMagnet = () => {
    const preview = previewCaptureRef.current?.();
    const artworkDetails = artwork
      ? `Uploaded artwork preview attached. Image position: horizontal ${adjustment.horizontal}, vertical ${adjustment.vertical}; zoom ${adjustment.zoom.toFixed(2)}×.`
      : 'No custom artwork uploaded; showing the neutral light print area.';

    onRequest({
      text: `Personalized acrylic magnet — ₱54 each\n2.7 × 3.5 in · clear acrylic.\nFull-color front · black magnetic back.\n${artworkDetails}\nShowcase artwork is a preview and will be confirmed with the shop before printing.`,
      imageDataUrl: preview ?? artwork ?? undefined,
      quantity: 1,
      serviceNames: ['Refrigerator Magnets'],
    });
  };

  return (
    <article className="keychain-product-card acrylic-magnet-product-card" aria-label="Custom acrylic magnet product card">
      <div className="keychain-product-card__preview-wrap acrylic-magnet-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/services/refrigerator-magnets.jpg" fallbackOnlyOnError />}>
            <InteractiveAcrylicMagnet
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
              <h2>Personalized acrylic magnet.</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱54</p>
          </div>

          <p className="keychain-product-card__specs">2.7 × 3.5 in · clear acrylic.</p>
          <p className="keychain-product-card__specs">Full-color front · black magnetic back.</p>

          <div className="mug-product-card__actions">
            <KeychainArtworkControls
              active={active}
              artwork={artwork}
              adjustment={adjustment}
              itemLabel="acrylic magnet"
              artworkSummaryLabel="Rounded front print"
              emptyInsertDescription="the neutral light print area"
              onArtworkChange={setArtwork}
              onAdjustmentChange={setAdjustment}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestMagnet}
              disabled={!active}
              aria-label="Request this custom acrylic magnet"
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
