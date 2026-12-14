import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';

const OPTIONS = [
  { value: 'en', label: 'English', lang: 'en' },
  { value: 'tl', label: 'Filipino', lang: 'tl-PH' },
] as const;

export function LanguageSwitcher() {
  const { language, setLanguage, t } = useLanguage();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const currentLabel = language === 'tl' ? 'Filipino' : 'English';

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('Choose language')}
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-[#151515] transition-colors hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1683a2] cursor-pointer"
      >
        <span>{currentLabel}</span>
        <ChevronDown className={`h-4 w-4 text-[#525252] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t('Choose language')}
          className="absolute right-0 z-50 mt-1.5 min-w-[9rem] rounded-xl border border-[#EAEAEA] bg-white p-1 shadow-[0_12px_30px_rgba(15,23,42,0.12)]"
        >
          {OPTIONS.map((option) => {
            const selected = language === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                lang={option.lang}
                onClick={() => {
                  setLanguage(option.value);
                  setOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-[#151515] transition-colors hover:bg-[#F5FAFC] cursor-pointer"
              >
                <span>{option.label}</span>
                {selected && <Check className="h-4 w-4 text-[#1683a2]" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
