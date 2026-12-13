import { ArrowUpRight, Check, Copy, Mail, MapPin, MessageCircle, Phone } from 'lucide-react';
import { useState } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import { ReviewSlider } from '../../components/ReviewSlider';
import { ShopHoursCard } from '../../components/ShopHoursCard';
import { ScrollReveal } from '../../components/ScrollReveal';
import { useAppStore } from '../../context/AppStoreContext';
import { SHOP_EMAIL, SHOP_LOCATION, SHOP_PHONE } from '../../data/services';

const CONTACT_CARDS = [
  {
    id: 'phone',
    label: 'Give us a call',
    value: SHOP_PHONE,
    icon: Phone,
    copyLabel: 'Copy phone number',
  },
  {
    id: 'email',
    label: 'Send us Email',
    value: SHOP_EMAIL,
    icon: Mail,
    copyLabel: 'Copy email address',
  },
  {
    id: 'address',
    label: 'Our Location',
    value: SHOP_LOCATION,
    icon: MapPin,
    copyLabel: 'Copy address',
  },
] as const;

async function copyContactValue(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall back for browsers that deny clipboard access.
    }
  }

  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  if (!copied) throw new Error('Clipboard copy failed');
}

export function ContactPage() {
  const { t } = useLanguage();
  const { openInquiryChat } = useAppStore();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyMessage, setCopyMessage] = useState('');

  async function handleCopy(card: (typeof CONTACT_CARDS)[number]) {
    try {
      await copyContactValue(card.value);
      setCopiedId(card.id);
      setCopyMessage(t('Copied to clipboard'));
    } catch {
      setCopiedId(null);
      setCopyMessage(t('Could not copy. Select and copy the text manually.'));
    }
  }

  return (
    <div>
      <section className="py-14 sm:py-16 lg:py-[4.375rem]">
        <div className="mx-auto max-w-[75rem] px-4 sm:px-6">
          {/* Contact page studio banner */}
          <div className="printula-rise flex flex-col gap-5 md:flex-row md:items-start">
            <div className="overflow-hidden rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] h-48 sm:h-56 md:h-[16rem] md:flex-1">
              <img
                src="/rjhub-shop-exterior.jpg"
                alt="RJ Print HUB storefront in Purok 4, Andili, Mawab, Davao de Oro"
                className="h-full w-full object-cover"
              />
            </div>
          </div>

          {/* Contact information and a direct-chat card share the space below the banner. */}
          <div className="mt-8 grid gap-8 lg:mt-10 lg:grid-cols-12 lg:items-start lg:gap-12">
            <div className="lg:col-span-5">
              <h1 className="heading-style-h2 printula-rise">{t('Contact Us')}</h1>
              <p className="text-size-regular printula-rise printula-delay-1 mt-4 max-w-sm">
                {t('Visit our print studio in Mawab or message us directly.')}
              </p>

              <div className="mt-8 space-y-4">
                {CONTACT_CARDS.map((card, idx) => {
                  const Icon = card.icon;
                  return (
                    <ScrollReveal key={card.id} delayMs={idx * 70}>
                      <div className="group flex items-center justify-between gap-4 rounded-[10px] border border-[var(--line)] bg-[var(--paper)] p-5 transition-colors duration-200 hover:border-[#BAE6FD]">
                        <div className="flex items-center gap-4 min-w-0">
                          <span className="inline-flex h-[3.125rem] w-[3.125rem] shrink-0 items-center justify-center rounded-[10px] bg-[var(--line)] text-black transition-colors duration-200 group-hover:bg-[#38BDF8]">
                            <Icon className="h-5 w-5" aria-hidden="true" />
                          </span>
                          <div className="min-w-0">
                            <p className="text-size-small">{t(card.label)}</p>
                            <p className="text-size-regular is-black-900 mt-1 break-words">
                              {card.value}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopy(card)}
                          aria-label={t(copiedId === card.id ? 'Copied to clipboard' : card.copyLabel)}
                          title={t(copiedId === card.id ? 'Copied to clipboard' : card.copyLabel)}
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--line)] text-black transition-colors duration-200 hover:bg-[#38BDF8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
                        >
                          {copiedId === card.id
                            ? <Check className="h-4 w-4" aria-hidden="true" />
                            : <Copy className="h-4 w-4" aria-hidden="true" />}
                        </button>
                      </div>
                    </ScrollReveal>
                  );
                })}
              </div>
              {copyMessage && <p role="status" aria-live="polite" className="mt-3 text-sm text-[#087fa1]">{copyMessage}</p>}
              <ShopHoursCard />
            </div>

            <div className="printula-scale-in printula-delay-2 flex items-start justify-center lg:col-span-7 lg:pt-16">
              <section className="w-full max-w-xl rounded-2xl border border-[#CDEAF2] bg-gradient-to-br from-[#F0FAFC] to-[var(--paper)] p-6 shadow-[0_16px_44px_rgba(21,33,39,0.07)] sm:p-8">
                <div className="flex items-start gap-4">
                  <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#DDF5FA] text-[#087fa1]">
                    <MessageCircle className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-xl font-semibold leading-snug text-[#151515] sm:text-2xl">{t('Need help with a print request?')}</h2>
                  </div>
                </div>
                <p className="mt-5 text-sm leading-6 text-[#667982] sm:text-base">
                  {t('Ask about a service, share your requirements, or follow up on a request. Our shop team will reply in the chat.')}
                </p>
                <p className="mt-4 rounded-xl border border-[#DCE8ED] bg-white/80 px-4 py-3 text-sm leading-6 text-[#536F79]">
                  {t('For a quicker answer, include the service name, quantity, size, and any customization details.')}
                </p>
                <button
                  type="button"
                  onClick={() => openInquiryChat()}
                  className="btn-printula mt-6 inline-flex min-h-12 items-center gap-2"
                >
                  <MessageCircle className="h-5 w-5" aria-hidden="true" />
                  {t('Message Us')}
                  <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </section>
            </div>
          </div>
        </div>
      </section>

      <ReviewSlider variant="homepage" />
    </div>
  );
}
