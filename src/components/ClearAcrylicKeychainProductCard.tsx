import { lazy, Suspense, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import type { KeychainPreviewCaptureRef } from './InteractiveClearAcrylicKeychain';
import type { MugArtworkAdjustment } from './MugArtworkControls';
import { KeychainArtworkControls } from './KeychainArtworkControls';
import { ThreePreviewPlaceholder } from './ThreePreviewPlaceholder';
import { useDeferredPreview } from '../hooks/useDeferredPreview';
import type { ChatDraftPayload } from '../types/domain';

const importInteractiveClearAcrylicKeychain = () => import('./InteractiveClearAcrylicKeychain').then((module) => ({ default: module.InteractiveClearAcrylicKeychain }));
let interactiveClearAcrylicKeychainModule: ReturnType<typeof importInteractiveClearAcrylicKeychain> | undefined;
const loadInteractiveClearAcrylicKeychain = () => (interactiveClearAcrylicKeychainModule ??= importInteractiveClearAcrylicKeychain());
const InteractiveClearAcrylicKeychain = lazy(loadInteractiveClearAcrylicKeychain);

interface ClearAcrylicKeychainProductCardProps {
  active: boolean;
  renderPreview: boolean;
  preloadPreview: boolean;
  onDraggingChange: (dragging: boolean) => void;
  onRequest: (draft: ChatDraftPayload) => void;
  requestButtonLabel: string;
}

const DEFAULT_ADJUSTMENT: MugArtworkAdjustment = { horizontal: 0, vertical: 0, zoom: 1 };

export function ClearAcrylicKeychainProductCard({
  active,
  renderPreview,
  preloadPreview,
  onDraggingChange,
  onRequest,
  requestButtonLabel,
}: ClearAcrylicKeychainProductCardProps) {
  const [artwork, setArtwork] = useState<string | null>(null);
  const [adjustment, setAdjustment] = useState(DEFAULT_ADJUSTMENT);
  const previewCaptureRef = useRef<KeychainPreviewCaptureRef['current']>(null);
  const previewStatus = useDeferredPreview(renderPreview, preloadPreview, loadInteractiveClearAcrylicKeychain);

  const requestKeychain = () => {
    const preview = previewCaptureRef.current?.();
    const artworkDetails = artwork
      ? `Uploaded artwork preview attached. Image position: horizontal ${adjustment.horizontal}, vertical ${adjustment.vertical}; zoom ${adjustment.zoom.toFixed(2)}×.`
      : 'No custom artwork uploaded; showing the clear acrylic insert preview.';

    onRequest({
      text: `Clear acrylic photo keychain — ₱40 each\nClear acrylic · 3.6 × 6.2 cm body.\n3 × 5 cm printable insert.\n${artworkDetails}\nShowcase artwork is a preview and will be confirmed with the shop before printing.`,
      imageDataUrl: preview ?? artwork ?? undefined,
      quantity: 1,
      serviceNames: ['Custom Keychains'],
    });
  };

  return (
    <article className="keychain-product-card clear-acrylic-keychain-product-card" aria-label="Clear acrylic photo keychain product card">
      <div className="keychain-product-card__preview-wrap clear-acrylic-keychain-product-card__preview-wrap">
        {previewStatus === 'ready' ? (
          <Suspense fallback={<ThreePreviewPlaceholder loading imageSrc="/services/custom-keychains.jpg" fallbackOnlyOnError />}>
            <InteractiveClearAcrylicKeychain
              active={active}
              renderPreview={renderPreview}
              artwork={artwork}
              adjustment={adjustment}
              previewCaptureRef={previewCaptureRef}
              onDraggingChange={onDraggingChange}
            />
          </Suspense>
        ) : <ThreePreviewPlaceholder loading={renderPreview && (previewStatus === 'idle' || previewStatus === 'loading')} error={previewStatus === 'error'} imageSrc="/services/custom-keychains.jpg" fallbackOnlyOnError />}
        <span className="mug-product-card__drag-hint" aria-hidden="true">
          Drag to rotate
        </span>

        <div className="keychain-product-card__details mug-product-card__details">
          <div className="mug-product-card__heading-row">
            <div className="mug-product-card__title-wrap">
              <h2>Custom photo keychain.</h2>
            </div>
            <p className="mug-product-card__price"><span>Price</span> ₱40</p>
          </div>

          <p className="keychain-product-card__specs">Clear acrylic · 3.6 × 6.2 cm body.</p>
          <p className="keychain-product-card__specs">3 × 5 cm printable insert.</p>

          <div className="mug-product-card__actions">
            <KeychainArtworkControls
              active={active}
              artwork={artwork}
              adjustment={adjustment}
              emptyInsertDescription="the frosted clear acrylic insert"
              onArtworkChange={setArtwork}
              onAdjustmentChange={setAdjustment}
            />
            <button
              type="button"
              className="mug-product-card__request"
              onClick={requestKeychain}
              disabled={!active}
              aria-label="Request a clear acrylic photo keychain"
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
