import { shouldUseStaticPreview } from './threePreviewPerformance';

interface ThreePreviewPlaceholderProps {
  loading?: boolean;
  error?: boolean;
  imageSrc?: string;
  imageAlt?: string;
  fallbackOnlyOnError?: boolean;
}

export function ThreePreviewPlaceholder({ loading = false, error = false, imageSrc, imageAlt = '', fallbackOnlyOnError = true }: ThreePreviewPlaceholderProps) {
  return <div
    className={`interactive-three-placeholder${loading ? ' is-loading' : ''}${error ? ' is-error' : ''}`}
    role={error ? 'alert' : undefined}
    aria-busy={loading}
  >
    {imageSrc && (!fallbackOnlyOnError || error || shouldUseStaticPreview()) && <img className="interactive-three-placeholder__image" src={imageSrc} alt={imageAlt} decoding="async" loading="lazy" />}
    {error && <div className="interactive-three-placeholder__message">
      <span>Preview couldn’t load. Reload the page to try again.</span>
      <button type="button" onClick={() => window.location.reload()}>Reload preview</button>
    </div>}
  </div>;
}
