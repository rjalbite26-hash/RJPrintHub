import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { Check, Clock3, ImagePlus, Pencil, Plus, Search, Settings2, Trash2, X } from 'lucide-react';
import { AdminModal } from '../components/AdminModal';
import { ShopHoursPanel } from '../components/ShopHoursPanel';
import { ALL_SERVICES } from '../../../src/data/services';
import { getServiceOrderFields } from '../../../src/data/serviceOrderFields';
import { createDefaultServiceImageOptions, IMAGE_OPTION_FIELD_BY_SERVICE } from '../../../src/data/serviceImageOptions';
import { MagnetStyleImagePreview } from '../../../src/components/MagnetStyleArtwork';
import { ServiceArtwork } from '../../../src/components/ServiceArtwork';
import type { ServiceImageOption, ServiceItem, ServiceOrderField, ServiceOrderFieldKind } from '../../../src/types/domain';
import { apiRequest, getCachedApiResponse, SERVICE_NAMES } from '../lib/api';
import { prepareImageUpload } from '../lib/imageUpload';
import { startVisiblePolling } from '../lib/visiblePolling';

const CATEGORIES = [
  { id: 'print-paper', label: 'Print & Paper' },
  { id: 'keepsakes-gifts', label: 'Keepsakes & Gifts' },
  { id: 'engraving-signage', label: 'Engraving & Signage' },
  { id: 'physical-services', label: 'Physical Service' },
] as const;

function firstAmount(value: string): number | null {
  const match = /([\d,]+(?:\.\d{1,2})?)/.exec(value);
  if (!match) return null;
  const amount = Number(match[1]!.replace(/,/g, ''));
  return Number.isFinite(amount) ? amount : null;
}

function prepareService(service: ServiceItem): ServiceItem {
  return {
    ...service,
    basePricePhp: service.basePricePhp === undefined ? firstAmount(service.pricePhp) : service.basePricePhp,
    reservationFeeAmount:
      service.reservationFeeAmount === undefined
        ? firstAmount(service.reservationFeePhp)
        : service.reservationFeeAmount,
  };
}

function parseDropdownChoiceLines(value: string): string[] {
  return value.split(/\r?\n/).map((choice) => choice.trim()).filter(Boolean);
}

type ServicesPayload = { overrides: ServiceItem[]; services?: ServiceItem[] };

type ImagePickerTarget =
  | { type: 'service' }
  | { type: 'option'; optionId: string }
  | { type: 'calendar'; templateId: string };

function mergeServices({ overrides, services: currentServices = [] }: ServicesPayload): ServiceItem[] {
  const byId = new Map(overrides.map((service) => [service.id, service]));
  const currentById = new Map(currentServices.map((service) => [service.id, service]));
  return ALL_SERVICES
    .map((base) => {
      const override = byId.get(base.id);
      return prepareService({
        ...base,
        ...currentById.get(base.id),
        ...override,
        orderFormConfigured: Boolean(override && Object.prototype.hasOwnProperty.call(override, 'orderFields')),
      });
    })
    .filter((service) => !service.isDeleted);
}

const ORDER_FIELD_KINDS: Array<{ value: ServiceOrderFieldKind; label: string }> = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'number', label: 'Number' },
  { value: 'select', label: 'Dropdown' },
  { value: 'checkbox', label: 'Checkbox' },
  { value: 'date', label: 'Date' },
  { value: 'artwork', label: 'Artwork upload' },
];

function newOrderField(kind: ServiceOrderFieldKind, index: number): ServiceOrderField {
  const labels: Record<ServiceOrderFieldKind, string> = {
    text: 'New text field', textarea: 'Additional details', number: 'Quantity or size',
    select: 'Choose an option', checkbox: 'Confirm this option', date: 'Date', artwork: 'Upload artwork',
  };
  return {
    key: `field_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 7)}`,
    label: labels[kind],
    kind,
    required: false,
    ...(kind === 'select' ? { options: ['Option 1', 'Option 2'] } : {}),
    ...(kind === 'artwork' ? { artworkAccept: 'images' as const, maxFileSizeMb: 5 } : {}),
  };
}

export function ServicesSetupPage() {
  const [activeTab, setActiveTab] = useState<'services' | 'shop-hours'>('services');
  const [services, setServices] = useState<ServiceItem[]>(() => {
    const cached = getCachedApiResponse<ServicesPayload>('/api/admin/services');
    return cached ? mergeServices(cached) : [];
  });
  const [editing, setEditing] = useState<ServiceItem | null>(null);
  const [choiceDrafts, setChoiceDrafts] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => !getCachedApiResponse('/api/admin/services'));
  const [saving, setSaving] = useState(false);
  const [processingServiceImage, setProcessingServiceImage] = useState(false);
  const [processingTemplateId, setProcessingTemplateId] = useState<string | null>(null);
  const [processingOptionId, setProcessingOptionId] = useState<string | null>(null);
  const [failedServiceImageSrcs, setFailedServiceImageSrcs] = useState<Set<string>>(() => new Set());
  const serviceLoadVersionRef = useRef(0);
  const initialServiceLoadStartedRef = useRef(false);
  const editorContentRef = useRef<HTMLDivElement>(null);
  const imagePickerInputRef = useRef<HTMLInputElement>(null);
  const imagePickerTargetRef = useRef<ImagePickerTarget | null>(null);
  const imagePickerScrollTopRef = useRef(0);
  const imagePickerReturnPendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadServices = useCallback(async (silent = false) => {
    const requestVersion = serviceLoadVersionRef.current;
    const cached = getCachedApiResponse<ServicesPayload>('/api/admin/services');
    if (!silent && cached) {
      setServices(mergeServices(cached));
      setLoading(false);
    } else if (!silent) setLoading(true);
    try {
      const payload = await apiRequest<ServicesPayload>('/api/admin/services');
      if (requestVersion === serviceLoadVersionRef.current) {
        setServices(mergeServices(payload));
        setError(null);
      }
    } catch (err) {
      if (requestVersion === serviceLoadVersionRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to load service settings.');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'services') return;
    if (!initialServiceLoadStartedRef.current) {
      initialServiceLoadStartedRef.current = true;
      void loadServices();
    }
    const stopPolling = startVisiblePolling(() => loadServices(true), 15_000);
    return stopPolling;
  }, [activeTab, loadServices]);

  useEffect(() => {
    function restoreAfterFilePicker() {
      if (!imagePickerReturnPendingRef.current) return;
      imagePickerReturnPendingRef.current = false;
      const scrollTop = imagePickerScrollTopRef.current;
      window.requestAnimationFrame(() => {
        if (editorContentRef.current) editorContentRef.current.scrollTop = scrollTop;
      });
    }

    window.addEventListener('focus', restoreAfterFilePicker);
    return () => window.removeEventListener('focus', restoreAfterFilePicker);
  }, []);

  useEffect(() => {
    if (!editing) imagePickerReturnPendingRef.current = false;
  }, [editing]);

  const visibleServices = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return services;
    return services.filter((service) =>
      `${service.serviceName} ${service.categoryLabel} ${service.description}`.toLowerCase().includes(query),
    );
  }, [search, services]);

  function getDropdownChoices(field: ServiceOrderField): string[] {
    const draft = choiceDrafts[field.key] ?? (field.options ?? []).join('\n');
    return parseDropdownChoiceLines(draft);
  }

  function openImagePicker(target: ImagePickerTarget) {
    imagePickerScrollTopRef.current = editorContentRef.current?.scrollTop ?? 0;
    imagePickerReturnPendingRef.current = true;
    imagePickerTargetRef.current = target;
    imagePickerInputRef.current?.click();
  }

  function handleImagePickerChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    const target = imagePickerTargetRef.current;
    event.currentTarget.value = '';
    imagePickerTargetRef.current = null;
    if (!file || !target) {
      restoreEditorScrollPosition();
      return;
    }

    if (target.type === 'service') {
      void selectServiceImage(file).finally(restoreEditorScrollPosition);
    } else if (target.type === 'option') {
      void selectImageOptionImage(target.optionId, file).finally(restoreEditorScrollPosition);
    } else {
      void selectCalendarTemplateImage(target.templateId, file).finally(restoreEditorScrollPosition);
    }
  }

  function restoreEditorScrollPosition() {
    imagePickerReturnPendingRef.current = false;
    const scrollTop = imagePickerScrollTopRef.current;
    window.requestAnimationFrame(() => {
      if (editorContentRef.current) editorContentRef.current.scrollTop = scrollTop;
    });
  }

  function openEditor(service: ServiceItem) {
    setError(null);
    setNotice(null);
    const supportsImageOptions = Boolean(IMAGE_OPTION_FIELD_BY_SERVICE[service.id]);
    const nextEditing: ServiceItem = {
      ...prepareService(service),
      imageOptions: supportsImageOptions
        ? service.imageOptions?.length ? [...service.imageOptions] : createDefaultServiceImageOptions(service)
        : undefined,
      calendarTemplates: service.id === 'a4-calendar'
        ? service.calendarTemplates?.map((template) => ({
          ...template,
          pricePhp: template.pricePhp ?? service.basePricePhp ?? firstAmount(service.pricePhp) ?? 0,
          defaultImageSrc: template.defaultImageSrc ?? template.imageSrc,
        })) ?? []
        : undefined,
      orderFields: (service.id === 'refrigerator-magnets'
        ? getServiceOrderFields(service)
        : service.orderFormConfigured ? [...(service.orderFields ?? [])] : getServiceOrderFields(service))
        .filter((field) => field.key !== 'calendarTemplate'),
      orderFormConfigured: true,
    };
    setChoiceDrafts(Object.fromEntries((nextEditing.orderFields ?? [])
      .filter((field) => field.kind === 'select')
      .map((field) => [field.key, (field.options ?? []).join('\n')])));
    setEditing(nextEditing);
  }

  async function saveService(event: FormEvent) {
    event.preventDefault();
    if (!editing || saving || processingServiceImage || processingTemplateId || processingOptionId) return;
    const imageOptionFieldKey = IMAGE_OPTION_FIELD_BY_SERVICE[editing.id];
    if (imageOptionFieldKey) {
      const options = (editing.imageOptions ?? []).filter((option) => option.fieldKey === imageOptionFieldKey);
      const labels = options.map((option) => option.label.trim().toLocaleLowerCase());
      if (!options.length) {
        setError('Keep at least one image option available for customers.');
        return;
      }
      if (options.some((option) => !option.label.trim() || option.label.trim().length > 80 || !option.imageSrc.trim() || !Number.isFinite(option.pricePhp) || option.pricePhp < 0 || option.pricePhp > 1_000_000)) {
        setError('Each option needs a label, an image, and a price from ₱0 to ₱1,000,000.');
        return;
      }
      if (new Set(labels).size !== labels.length) {
        setError('Each image option needs a different label.');
        return;
      }
    }
    if (editing.id === 'a4-calendar') {
      const templates = editing.calendarTemplates ?? [];
      const names = templates.map((template) => template.name.trim().toLowerCase());
      if (templates.length > 10) {
        setError('A calendar can have up to 10 templates. Remove one before adding another.');
        return;
      }
      if (templates.some((template) => !template.name.trim() || !template.imageSrc.trim() || !Number.isFinite(template.pricePhp) || (template.pricePhp ?? -1) < 0 || (template.pricePhp ?? 1_000_001) > 1_000_000)) {
        setError('Each calendar template needs a name, preview image, and price from ₱0 to ₱1,000,000.');
        return;
      }
      if (new Set(names).size !== names.length) {
        setError('Each calendar template needs a different name.');
        return;
      }
    }
    const orderFields = (editing.orderFields ?? []).map((field) => {
      if (field.kind !== 'select') return field;
      const choices = parseDropdownChoiceLines(choiceDrafts[field.key] ?? (field.options ?? []).join('\n'));
      const defaultValue = field.defaultValue?.trim();
      return {
        ...field,
        options: choices,
        defaultValue: defaultValue && choices.includes(defaultValue) ? defaultValue : undefined,
      };
    });
    const dropdownFields = orderFields.filter((field) => field.kind === 'select');
    if (dropdownFields.some((field) => !field.options?.length)) {
      setError('Add at least one choice to each dropdown field.');
      return;
    }
    if (dropdownFields.some((field) => (field.options?.length ?? 0) > 20)) {
      setError('Each dropdown can have up to 20 choices.');
      return;
    }
    if (dropdownFields.some((field) => field.options?.some((choice) => choice.length > 80))) {
      setError('Each dropdown choice must be 80 characters or fewer.');
      return;
    }
    const orderFieldsWithValidConditions = orderFields.map((field) => {
      const condition = field.condition;
      if (!condition) return field;
      const parent = orderFields.find((candidate) => candidate.key === condition.fieldKey);
      if (parent?.kind === 'select' && !parent.options?.includes(condition.value)) {
        return parent.options?.length
          ? { ...field, condition: { ...condition, value: parent.options[0]! } }
          : { ...field, condition: undefined };
      }
      if (parent?.kind === 'checkbox' && !['true', 'false'].includes(condition.value)) {
        return { ...field, condition: { ...condition, value: 'true' } };
      }
      if (!parent || !['select', 'checkbox'].includes(parent.kind)) return { ...field, condition: undefined };
      return field;
    });
    const magnetStyleLabels = (editing.imageOptions ?? [])
      .filter((option) => option.fieldKey === 'magnetStyle')
      .map((option) => option.label.trim())
      .filter(Boolean);
    const isNewService = editing.id === '__new__';
    const baseSlug = editing.serviceName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `service-${Date.now()}`;
    const existingIds = new Set(services.map((item) => item.id));
    let resolvedId = isNewService ? baseSlug : editing.id;
    if (isNewService && existingIds.has(resolvedId)) {
      let suffix = 2;
      while (existingIds.has(`${baseSlug}-${suffix}`)) suffix += 1;
      resolvedId = `${baseSlug}-${suffix}`;
    }
    const finalOrderFields = editing.id === 'refrigerator-magnets'
      ? orderFieldsWithValidConditions.map((field) => field.key !== 'magnetStyle' ? field : {
          ...field,
          options: magnetStyleLabels,
          defaultValue: magnetStyleLabels.includes(field.defaultValue ?? '') ? field.defaultValue : magnetStyleLabels[0],
        })
      : orderFieldsWithValidConditions;
    setSaving(true);
    setError(null);
    setNotice(null);
    const payload = prepareService({
      ...editing,
      id: resolvedId,
      slug: isNewService ? resolvedId : editing.slug,
      orderFields: editing.id === 'a4-calendar'
        ? finalOrderFields.filter((field) => field.key !== 'calendarTemplate')
        : finalOrderFields,
      orderFormConfigured: true,
    });
    try {
      const result = await apiRequest<{ service: ServiceItem }>(`/api/admin/services/${encodeURIComponent(payload.id)}`, {
        method: 'PATCH',
        body: payload,
      });
      const updated = prepareService(result.service);
      serviceLoadVersionRef.current += 1;
      setServices((current) =>
        current.some((service) => service.id === updated.id)
          ? current.map((service) => service.id === updated.id ? updated : service)
          : [updated, ...current],
      );
      SERVICE_NAMES[updated.id] = updated.serviceName;
      setEditing(null);
      setNotice(`${updated.serviceName} settings saved. Customer request forms will update automatically.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save service settings.');
    } finally {
      setSaving(false);
    }
  }

  function startCreatingService() {
    setError(null);
    setNotice(null);
    setChoiceDrafts({});
    setEditing(prepareService({
      ...ALL_SERVICES[0]!,
      id: '__new__',
      slug: 'new-service',
      code: 'NEW',
      serviceName: '',
      description: '',
      category: 'print-paper',
      categoryLabel: 'Print & paper',
      pastelHex: '#EAF8FC',
      pricePhp: '₱0',
      reservationFeePhp: '₱0',
      inquiryGuidance: '',
      imageSrc: undefined,
      sizeNote: undefined,
      isActive: true,
      orderFields: [],
      imageOptions: undefined,
      calendarTemplates: undefined,
    }));
  }

  function updateEditing<K extends keyof ServiceItem>(key: K, value: ServiceItem[K]) {
    setEditing((current) => current ? { ...current, [key]: value } : current);
  }

  async function selectServiceImage(file: File | undefined) {
    if (!file) return;
    setError(null);
    setProcessingServiceImage(true);
    try {
      const imageSrc = await prepareImageUpload(file);
      setFailedServiceImageSrcs((current) => {
        const next = new Set(current);
        next.delete(imageSrc);
        return next;
      });
      updateEditing('imageSrc', imageSrc);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to prepare this service image. Choose another image and try again.');
    } finally {
      setProcessingServiceImage(false);
    }
  }

  function updateImageOption(optionId: string, patch: Partial<ServiceImageOption>) {
    setEditing((current) => current ? {
      ...current,
      imageOptions: (current.imageOptions ?? []).map((option) => option.id === optionId ? { ...option, ...patch } : option),
    } : current);
  }

  function addImageOption() {
    if (!editing) return;
    const fieldKey = IMAGE_OPTION_FIELD_BY_SERVICE[editing.id];
    if (!fieldKey) return;
    const option: ServiceImageOption = {
      id: `option-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`,
      fieldKey,
      label: '',
      pricePhp: editing.basePricePhp ?? firstAmount(editing.pricePhp) ?? 0,
      imageSrc: '',
      ...(editing.id === 'refrigerator-magnets' ? { defaultImageSrc: editing.imageSrc || '/services/refrigerator-magnets.jpg' } : {}),
    };
    setError(null);
    setEditing((current) => current ? { ...current, imageOptions: [...(current.imageOptions ?? []), option] } : current);
  }

  function removeImageOption(optionId: string) {
    setEditing((current) => current ? { ...current, imageOptions: (current.imageOptions ?? []).filter((option) => option.id !== optionId) } : current);
  }

  async function selectImageOptionImage(optionId: string, file: File | undefined) {
    if (!file) return;
    setError(null);
    setProcessingOptionId(optionId);
    try {
      const imageSrc = await prepareImageUpload(file);
      setEditing((current) => current ? {
        ...current,
        imageOptions: (current.imageOptions ?? []).map((option) => option.id === optionId
          ? { ...option, imageSrc, ...(option.defaultImageSrc || current.id === 'refrigerator-magnets' ? {} : { defaultImageSrc: imageSrc }) }
          : option),
      } : current);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to prepare this image. Choose another image and try again.');
    } finally {
      setProcessingOptionId(null);
    }
  }

  function addCalendarTemplate() {
    setError(null);
    const id = `calendar-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`}`;
    setEditing((current) => current ? {
      ...current,
      calendarTemplates: [...(current.calendarTemplates ?? []), {
        id,
        name: `Calendar design ${(current.calendarTemplates?.length ?? 0) + 1}`,
        imageSrc: '',
        isActive: true,
        pricePhp: current.basePricePhp ?? firstAmount(current.pricePhp) ?? 0,
        defaultImageSrc: current.imageSrc ?? '',
      }],
    } : current);
  }

  function updateCalendarTemplate(templateId: string, patch: { name?: string; isActive?: boolean; imageSrc?: string; pricePhp?: number; defaultImageSrc?: string }) {
    setEditing((current) => current ? {
      ...current,
      calendarTemplates: (current.calendarTemplates ?? []).map((template) => template.id === templateId ? { ...template, ...patch } : template),
    } : current);
  }

  function removeCalendarTemplate(templateId: string) {
    setEditing((current) => current ? {
      ...current,
      calendarTemplates: (current.calendarTemplates ?? []).filter((template) => template.id !== templateId),
    } : current);
  }

  async function selectCalendarTemplateImage(templateId: string, file: File | undefined) {
    if (!file) return;
    setError(null);
    setProcessingTemplateId(templateId);
    try {
      const imageSrc = await prepareImageUpload(file);
      updateCalendarTemplate(templateId, { imageSrc });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to prepare this template image. Choose another image and try again.');
    } finally {
      setProcessingTemplateId(null);
    }
  }

  function updateOrderField(index: number, patch: Partial<ServiceOrderField>) {
    setEditing((current) => {
      if (!current) return current;
      const currentFields = current.orderFields ?? [];
      const editedField = currentFields[index];
      const nextFields = currentFields.map((field, fieldIndex) => {
        if (fieldIndex === index) return { ...field, ...patch };
        const condition = field.condition;
        if (!condition || condition.fieldKey !== editedField?.key) return field;
        const parentKind = patch.kind ?? editedField.kind;
        if (parentKind !== 'select' && parentKind !== 'checkbox') return { ...field, condition: undefined };
        if (parentKind === 'checkbox' && condition.value !== 'true' && condition.value !== 'false') {
          return { ...field, condition: { ...condition, value: 'true' } };
        }
        const parentOptions = patch.options ?? editedField.options;
        if (parentKind === 'select' && parentOptions && !parentOptions.includes(condition.value)) {
          return parentOptions.length ? { ...field, condition: { ...condition, value: parentOptions[0]! } } : { ...field, condition: undefined };
        }
        return field;
      });
      return { ...current, orderFields: nextFields };
    });
  }

  function addOrderField(kind: ServiceOrderFieldKind) {
    setEditing((current) => current ? {
      ...current,
      orderFields: [...(current.orderFields ?? []), newOrderField(kind, current.orderFields?.length ?? 0)],
    } : current);
  }

  function moveOrderField(index: number, direction: -1 | 1) {
    setEditing((current) => {
      if (!current) return current;
      const fields = [...(current.orderFields ?? [])];
      const target = index + direction;
      if (target < 0 || target >= fields.length) return current;
      const moving = fields[index]!;
      const other = fields[target]!;
      if (direction < 0 && moving.condition?.fieldKey === other.key) return current;
      if (direction > 0 && other.condition?.fieldKey === moving.key) return current;
      [fields[index], fields[target]] = [fields[target]!, fields[index]!];
      return { ...current, orderFields: fields };
    });
  }

  function removeOrderField(index: number) {
    const removedKey = editing?.orderFields?.[index]?.key;
    if (removedKey) {
      setChoiceDrafts((current) => {
        const next = { ...current };
        delete next[removedKey];
        return next;
      });
    }
    setEditing((current) => {
      if (!current) return current;
      const removedKey = current.orderFields?.[index]?.key;
      const removedArtwork = current.orderFields?.[index]?.kind === 'artwork';
      return {
        ...current,
        orderFields: (current.orderFields ?? [])
          .filter((_, fieldIndex) => fieldIndex !== index)
          .map((field) => ({
            ...field,
            ...(field.condition?.fieldKey === removedKey ? { condition: undefined } : {}),
            ...(removedArtwork ? { requiredWithoutArtwork: undefined } : {}),
          })),
      };
    });
  }

  return (
    <div className="w-full space-y-6 pb-4">
      <input
        ref={imagePickerInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        aria-label="Choose an image for the service editor"
        onChange={handleImagePickerChange}
      />
      <div role="tablist" aria-label="Services setup sections" className="flex gap-2 overflow-x-auto border-b border-[#DCE8ED]">
        {([
          { id: 'services', label: 'Services', Icon: Settings2 },
          { id: 'shop-hours', label: 'Shop Hours', Icon: Clock3 },
        ] as const).map(({ id, label, Icon }) => (
          <button
            key={id}
            id={`services-setup-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            aria-controls={`services-setup-panel-${id}`}
            tabIndex={activeTab === id ? 0 : -1}
            onClick={() => setActiveTab(id)}
            onKeyDown={(event) => {
              if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const nextTab = event.key === 'Home' ? 'services'
                : event.key === 'End' ? 'shop-hours'
                  : event.key === 'ArrowRight' ? (activeTab === 'services' ? 'shop-hours' : 'services')
                    : (activeTab === 'services' ? 'shop-hours' : 'services');
              setActiveTab(nextTab);
              document.getElementById(`services-setup-tab-${nextTab}`)?.focus();
            }}
            className={`relative inline-flex min-h-12 shrink-0 items-center gap-2 px-4 text-sm font-semibold transition-colors duration-200 ${activeTab === id ? 'text-[#087fa1]' : 'text-[#667982] hover:text-[#087fa1]'}`}
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {label}
            <span aria-hidden="true" className={`absolute inset-x-3 bottom-0 h-0.5 origin-left rounded-full bg-[#0799bf] transition-transform duration-300 ease-out ${activeTab === id ? 'scale-x-100' : 'scale-x-0'}`} />
          </button>
        ))}
      </div>

      <div
        id="services-setup-panel-services"
        role="tabpanel"
        aria-labelledby="services-setup-tab-services"
        hidden={activeTab !== 'services'}
        className="space-y-6"
      >
      <section className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-[#667982]">Manage service details, pricing, reservation fees, and availability shown to customers.</p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={startCreatingService}
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-[#087fa1] px-4 text-sm font-semibold text-white hover:bg-[#076d89]"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Create service
          </button>
          <div className="rounded-2xl border border-[#DCE8ED] bg-[#FFFFFF]/85 px-4 py-2.5 text-sm text-[#667982]">
            <span className="font-semibold text-[#151515]">{services.length}</span> services · <span className="font-semibold text-[#28785D]">{services.filter((service) => service.isActive).length}</span> active
          </div>
        </div>
      </section>

      {error && !editing && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-3 text-sm text-[#A63A27]">
          <span>{services.length ? `Refresh failed: ${error}. Showing the last loaded services.` : error}</span>
          <button type="button" onClick={() => void loadServices(false)} className="min-h-10 rounded-xl border border-[#E7B4A9] bg-white px-3 font-semibold">Retry</button>
        </div>
      )}
      {notice && <div role="status" className="rounded-2xl border border-[#CBE2D1] bg-[#EFF7F0] px-4 py-3 text-sm text-[#286047]">{notice}</div>}

      <div className="relative max-w-md">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#858585]" aria-hidden="true" />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search services..."
          aria-label="Search services"
          className="h-11 w-full rounded-full border border-[#DCE8ED] bg-[#FFFFFF] pl-10 pr-4 text-sm text-[#151515] placeholder:text-[#858585] focus:border-[#0799bf]"
        />
      </div>

      {loading ? (
        <p className="py-10 text-center text-sm text-[#667982]">Loading services...</p>
      ) : error && services.length === 0 ? (
        <p className="py-10 text-center text-sm text-[#667982]">Service settings could not be loaded. Use Retry above.</p>
      ) : visibleServices.length === 0 ? (
        <div className="rounded-[24px] border border-[#DCE8ED] bg-[#FFFFFF]/85 p-8 text-center text-sm text-[#667982]">No services match that search.</div>
      ) : (
        <section aria-label="Service catalog" className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {visibleServices.map((service) => (
            <article key={service.id} className="relative min-w-0 rounded-[22px] border border-[#DCE8ED] bg-[#FFFFFF]/90 p-5 shadow-[0_4px_18px_rgba(75,56,35,0.04)]">
              <div className="relative mb-4 aspect-[4/3] overflow-hidden rounded-[16px] border border-black/5 bg-white">
                {service.imageSrc && !failedServiceImageSrcs.has(service.imageSrc) ? (
                  <img
                    src={service.imageSrc}
                    alt={service.serviceName}
                    loading="lazy"
                    className="h-full w-full object-cover"
                    onError={() => {
                      const imageSrc = service.imageSrc;
                      if (imageSrc) setFailedServiceImageSrcs((current) => new Set(current).add(imageSrc));
                    }}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center p-4" style={{ backgroundColor: service.pastelHex }}>
                    <ServiceArtwork serviceId={service.id} pastelHex={service.pastelHex} className="max-h-full max-w-[230px]" />
                  </div>
                )}
              </div>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-base font-bold text-[#151515]">{service.serviceName}</h2>
                  <p className="mt-0.5 text-xs text-[#667982]">{service.categoryLabel}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${service.isActive ? 'bg-[#E7F2E8] text-[#286047]' : 'bg-[#F2EDE6] text-[#796E63]'}`}>
                  {service.isActive ? 'Active' : 'Hidden'}
                </span>
              </div>
              <p className="mt-4 line-clamp-2 min-h-10 text-sm leading-relaxed text-[#536F79]">{service.description}</p>
              <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-[#DCE8ED] pt-3">
                <div className="min-w-0 flex-1 basis-[calc(50%-0.5rem)] sm:basis-auto">
                  <p className="text-xs text-[#858585]">Price</p>
                  <p className="truncate text-sm font-semibold text-[#152127]">{service.pricePhp}</p>
                </div>
                <div className="min-w-0 flex-1 basis-[calc(50%-0.5rem)] text-right sm:basis-auto">
                  <p className="text-xs text-[#858585]">Reservation</p>
                  <p className="truncate text-sm font-medium text-[#536F79]">{service.reservationFeePhp}</p>
                </div>
                <button
                  type="button"
                  onClick={() => openEditor(service)}
                  className="inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-full border border-[#BFEAF4] bg-[#E4F8FC] px-4 py-2 text-xs font-semibold text-[#087fa1] transition-colors hover:bg-[#D3F3F9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:ml-auto sm:w-auto"
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit service
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {editing && (
        <AdminModal ariaLabelledBy="service-editor-title" scrollMode="contained">
          <form
            onSubmit={(event) => void saveService(event)}
            onInvalidCapture={(event) => {
              const target = event.currentTarget.querySelector<HTMLElement>(':invalid');
              if (!target) return;
              setError('Please complete or correct the highlighted field before saving.');
              window.requestAnimationFrame(() => {
                target.scrollIntoView({ block: 'center', behavior: 'smooth' });
                target.focus({ preventScroll: true });
              });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && event.target instanceof HTMLInputElement && !['checkbox', 'radio', 'file', 'button', 'submit'].includes(event.target.type)) {
                event.preventDefault();
              }
            }}
            className="flex h-[calc(100dvh-1rem)] min-h-0 max-h-[calc(100dvh-1rem)] w-full max-w-3xl flex-col overflow-hidden rounded-[24px] border border-[#DCE8ED] bg-[#FFFFFF] shadow-2xl sm:h-[min(92dvh,calc(100dvh-2rem))] sm:max-h-[min(92dvh,calc(100dvh-2rem))]"
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[#DCE8ED] px-5 py-4 sm:px-7">
              <div>
                <h2 id="service-editor-title" className="text-xl font-bold text-[#151515]">
                  {editing.id === '__new__' ? 'Create service' : `Edit ${editing.serviceName}`}
                </h2>
                <p className="mt-1 text-sm text-[#667982]">{editing.categoryLabel} · Update customer information, pricing, and the request form for this service.</p>
              </div>
              <button type="button" onClick={() => setEditing(null)} aria-label="Close service editor" className="rounded-xl p-2 text-[#667982] hover:bg-[#F5FAFC]">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div ref={editorContentRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain touch-pan-y px-5 py-5 sm:px-7">
              <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="service-details-title">
                <div>
                  <h3 id="service-details-title" className="text-base font-bold text-[#151515]">Service details</h3>
                  <p className="mt-1 text-sm leading-5 text-[#667982]">These details identify the service and appear on its customer page.</p>
                </div>
                <label className="flex items-center justify-between gap-4 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] px-4 py-3">
                  <span><span className="block text-sm font-semibold text-[#151515]">Show this service to customers</span><span className="mt-0.5 block text-xs text-[#667982]">Hidden services stay in this setup list.</span></span>
                  <input type="checkbox" checked={editing.isActive} onChange={(event) => updateEditing('isActive', event.target.checked)} className="h-5 w-5 accent-[#28785D]" />
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Service name"><input required minLength={2} maxLength={100} value={editing.serviceName} onChange={(event) => updateEditing('serviceName', event.target.value)} className={inputClass} /></Field>
                  <Field label="Category">
                    <select value={editing.category} onChange={(event) => updateEditing('category', event.target.value as ServiceItem['category'])} className={inputClass}>
                      {CATEGORIES.map((category) => <option key={category.id} value={category.id}>{category.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Category label"><input required maxLength={80} value={editing.categoryLabel} onChange={(event) => updateEditing('categoryLabel', event.target.value)} className={inputClass} /></Field>
                  <Field label="Description" className="sm:col-span-2"><textarea rows={3} maxLength={1000} value={editing.description} onChange={(event) => updateEditing('description', event.target.value)} className={inputClass} /></Field>
                </div>
              </section>

              <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="service-image-title">
                <div>
                  <h3 id="service-image-title" className="text-base font-bold text-[#151515]">Service image</h3>
                  <p className="mt-1 text-sm leading-5 text-[#667982]">This saved image is the main photo on the admin and customer service cards.</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] sm:items-center">
                  <div className="aspect-[4/3] overflow-hidden rounded-xl border border-[#DCE8ED] bg-[#F8FBFC]">
                    {editing.imageSrc && !failedServiceImageSrcs.has(editing.imageSrc) ? (
                      <img
                        src={editing.imageSrc}
                        alt={`${editing.serviceName} service preview`}
                        className="h-full w-full object-cover"
                        onError={() => {
                          const imageSrc = editing.imageSrc;
                          if (imageSrc) setFailedServiceImageSrcs((current) => new Set(current).add(imageSrc));
                        }}
                      />
                    ) : (
                      <div className="flex h-full items-center justify-center p-4" style={{ backgroundColor: editing.pastelHex }}>
                        <ServiceArtwork serviceId={editing.id} pastelHex={editing.pastelHex} className="max-h-full max-w-[230px]" />
                      </div>
                    )}
                  </div>
                  <div className="space-y-3">
                    <button type="button" onClick={() => openImagePicker({ type: 'service' })} disabled={processingServiceImage || saving} className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[#BFEAF4] bg-[#F0FBFD] px-4 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#E4F8FC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] disabled:cursor-not-allowed disabled:opacity-60">
                      <ImagePlus className="h-4 w-4" aria-hidden="true" />
                      {processingServiceImage ? 'Preparing image…' : editing.imageSrc ? 'Replace service image' : 'Upload service image'}
                    </button>
                    <p className="text-xs leading-5 text-[#667982]">JPG, PNG, or WebP · up to 8 MB. The image is optimized before saving. If no image is saved, the service card uses its existing fallback.</p>
                  </div>
                </div>
              </section>

              <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="service-pricing-title">
                <div>
                  <h3 id="service-pricing-title" className="text-base font-bold text-[#151515]">Pricing</h3>
                  <p className="mt-1 text-sm leading-5 text-[#667982]">Set the price customers see and the numeric starting price used for request estimates.</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Customer-facing price"><input maxLength={120} placeholder="e.g. ₱120 per mug or Price on request" value={editing.pricePhp} onChange={(event) => updateEditing('pricePhp', event.target.value)} className={inputClass} /></Field>
                  <Field label="Base price (PHP)"><CurrencyInput min="0" max="1000000" step="0.01" value={editing.basePricePhp ?? ''} onChange={(event) => updateEditing('basePricePhp', event.target.value === '' ? null : Number(event.target.value))} /></Field>
                </div>
              </section>

              <section className="space-y-3 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="service-guidance-title">
                <div>
                  <h3 id="service-guidance-title" className="text-base font-bold text-[#151515]">Request form guidance</h3>
                  <p className="mt-1 text-sm leading-5 text-[#667982]">This guidance appears above the customer’s service fields.</p>
                </div>
                <Field label="Inquiry guidance"><textarea rows={2} maxLength={500} value={editing.inquiryGuidance} onChange={(event) => updateEditing('inquiryGuidance', event.target.value)} className={inputClass} /></Field>
              </section>

                {IMAGE_OPTION_FIELD_BY_SERVICE[editing.id] && (
                  <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="service-image-options-title">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 id="service-image-options-title" className="text-sm font-semibold text-[#151515]">Customer image options</h3>
                        <p className="mt-1 text-xs leading-5 text-[#667982]">These cards appear in the customer request form. Set each option’s label, price, and image.</p>
                      </div>
                      <button type="button" disabled={(editing.imageOptions?.length ?? 0) >= 20 || Boolean(processingOptionId)} onClick={addImageOption} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-full border border-[#BFEAF4] bg-[#F0FBFD] px-4 text-sm font-semibold text-[#087fa1] hover:bg-[#E4F8FC] disabled:cursor-not-allowed disabled:opacity-50">
                        <Plus className="h-4 w-4" aria-hidden="true" /> Add option
                      </button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {(editing.imageOptions ?? []).filter((option) => option.fieldKey === IMAGE_OPTION_FIELD_BY_SERVICE[editing.id]).map((option, index) => (
                        <article key={option.id} className="min-w-0 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] p-3">
                          <div className="grid gap-3 sm:grid-cols-[7rem_minmax(0,1fr)]">
                            <div className="aspect-square overflow-hidden rounded-lg border border-[#DCE8ED] bg-white">
                              {editing.id === 'refrigerator-magnets' && option.imageSrc && option.imageSrc === option.defaultImageSrc
                                ? <MagnetStyleImagePreview styleName={option.label || 'Magnet'} variantIndex={index} imageSrc={option.imageSrc} defaultImageSrc={option.defaultImageSrc} />
                                : option.imageSrc
                                  ? <img src={option.imageSrc} alt={`${option.label || 'Option'} preview`} className="h-full w-full object-contain" />
                                  : <div className="flex h-full items-center justify-center p-2 text-center text-xs text-[#82939A]">Upload an image</div>}
                            </div>
                            <div className="min-w-0 space-y-3">
                              <Field label="Option label"><input required maxLength={80} value={option.label} onChange={(event) => updateImageOption(option.id, { label: event.target.value })} className={inputClass} /></Field>
                              <Field label="Price (PHP)"><CurrencyInput required min="0" max="1000000" step="0.01" value={option.pricePhp} onChange={(event) => updateImageOption(option.id, { pricePhp: event.target.value === '' ? Number.NaN : Number(event.target.value) })} /></Field>
                            </div>
                          </div>
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" onClick={() => openImagePicker({ type: 'option', optionId: option.id })} disabled={Boolean(processingOptionId)} className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#BFEAF4] bg-white px-3 text-xs font-semibold text-[#087fa1] hover:bg-[#F0FBFD] disabled:cursor-not-allowed disabled:opacity-60">
                              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />{processingOptionId === option.id ? 'Preparing…' : option.imageSrc ? 'Replace image' : 'Upload image'}
                            </button>
                            {option.defaultImageSrc && <button type="button" disabled={Boolean(processingOptionId) || option.imageSrc === option.defaultImageSrc} onClick={() => updateImageOption(option.id, { imageSrc: option.defaultImageSrc })} className="min-h-10 rounded-lg border border-[#DCE8ED] bg-white px-3 text-xs font-medium text-[#667982] hover:bg-[#F5FAFC] disabled:cursor-not-allowed disabled:opacity-50">Restore default image</button>}
                            <button type="button" disabled={Boolean(processingOptionId)} onClick={() => removeImageOption(option.id)} className="ml-auto inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[#F1D0C7] bg-white px-3 text-xs font-semibold text-[#A43A2B] hover:bg-[#FFF2EF] disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                            <span className="self-center text-[11px] text-[#667982]">Option {index + 1}</span>
                          </div>
                        </article>
                      ))}
                    </div>
                    <p className="text-xs text-[#667982]">JPG, PNG, or WebP · up to 8 MB. Images are optimized before saving. At least one option is required.</p>
                  </section>
                )}
                {editing.id === 'a4-calendar' && (
                  <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="calendar-templates-title">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 id="calendar-templates-title" className="text-base font-bold text-[#151515]">Calendar templates</h3>
                        <p className="mt-1 text-sm leading-5 text-[#667982]">Active templates appear as image cards in the customer order form. JPG, PNG, and WebP images are optimized before saving.</p>
                      </div>
                      <button type="button" disabled={(editing.calendarTemplates?.length ?? 0) >= 10 || Boolean(processingTemplateId)} onClick={addCalendarTemplate} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-full border border-[#BFEAF4] bg-[#F0FBFD] px-4 text-sm font-semibold text-[#087fa1] hover:bg-[#E4F8FC] disabled:cursor-not-allowed disabled:opacity-50">
                        <Plus className="h-4 w-4" aria-hidden="true" /> Add template
                      </button>
                    </div>
                    {(editing.calendarTemplates ?? []).length === 0 ? (
                      <p className="rounded-xl border border-dashed border-[#DCE8ED] px-4 py-5 text-sm text-[#667982]">No templates yet. Add a template to let customers choose a calendar design.</p>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {(editing.calendarTemplates ?? []).map((template, index) => (
                          <article key={template.id} className="min-w-0 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] p-3">
                            <div className="flex items-start gap-3">
                              <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#DCE8ED] bg-white">
                                {template.imageSrc ? <img src={template.imageSrc} alt={`${template.name || 'Calendar template'} preview`} className="h-full w-full object-contain" /> : <ImagePlus className="h-7 w-7 text-[#9aadb5]" aria-hidden="true" />}
                              </div>
                              <div className="min-w-0 flex-1 space-y-2">
                                <Field label="Template name"><input required maxLength={80} value={template.name} onChange={(event) => updateCalendarTemplate(template.id, { name: event.target.value })} className={inputClass} /></Field>
                                <Field label="Price (PHP)"><CurrencyInput required min="0" max="1000000" step="0.01" value={template.pricePhp ?? ''} onChange={(event) => updateCalendarTemplate(template.id, { pricePhp: event.target.value === '' ? Number.NaN : Number(event.target.value) })} /></Field>
                                <label className="inline-flex min-h-9 items-center gap-2 text-xs font-medium text-[#536F79]">
                                  <input type="checkbox" checked={template.isActive} onChange={(event) => updateCalendarTemplate(template.id, { isActive: event.target.checked })} className="h-4 w-4 accent-[#28785D]" /> Available to customers
                                </label>
                              </div>
                            </div>
                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <button type="button" onClick={() => openImagePicker({ type: 'calendar', templateId: template.id })} disabled={Boolean(processingTemplateId)} className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-2 rounded-lg border border-[#BFEAF4] bg-white px-3 text-xs font-semibold text-[#087fa1] hover:bg-[#F0FBFD] disabled:cursor-not-allowed disabled:opacity-60">
                                <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                                {processingTemplateId === template.id ? 'Preparing…' : template.imageSrc ? 'Replace image' : 'Upload image'}
                              </button>
                              {template.defaultImageSrc && <button type="button" disabled={Boolean(processingTemplateId) || template.imageSrc === template.defaultImageSrc} onClick={() => updateCalendarTemplate(template.id, { imageSrc: template.defaultImageSrc })} className="min-h-10 rounded-lg border border-[#DCE8ED] bg-white px-3 text-xs font-medium text-[#667982] hover:bg-[#F5FAFC] disabled:cursor-not-allowed disabled:opacity-50">Restore default image</button>}
                              <button type="button" onClick={() => removeCalendarTemplate(template.id)} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[#F1D0C7] bg-white px-3 text-xs font-semibold text-[#A43A2B] hover:bg-[#FFF2EF]"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                              <span className="text-[11px] text-[#667982]">Template {index + 1}</span>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                    <p className="text-xs text-[#667982]">Up to 10 templates. Each needs a unique name and an image (up to 8 MB before optimization).</p>
                  </section>
                )}

              <section className="space-y-4 rounded-2xl border border-[#DCE8ED] bg-white p-4 sm:p-5" aria-labelledby="order-fields-heading">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h3 id="order-fields-heading" className="text-base font-bold text-[#151515]">Customer order form</h3>
                    <p className="mt-1 max-w-xl text-sm leading-5 text-[#667982]">These fields directly control the Service Request Details customers see for <strong>{editing.serviceName}</strong>. Saved answers on earlier requests are preserved.</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-[#F5F1EA] px-3 py-1 text-xs font-semibold text-[#667982]">{(editing.orderFields ?? []).length} / 20 fields</span>
                </div>

                <div className="flex flex-wrap gap-2" aria-label="Add a form field">
                  {ORDER_FIELD_KINDS.map((kind) => (
                    <button key={kind.value} type="button" disabled={(editing.orderFields ?? []).length >= 20 || (kind.value === 'artwork' && Boolean(editing.orderFields?.some((field) => field.kind === 'artwork')))} onClick={() => addOrderField(kind.value)} className="min-h-10 rounded-full border border-[#BFEAF4] bg-[#F0FBFD] px-3.5 text-xs font-semibold text-[#087fa1] transition-colors hover:bg-[#E4F8FC] disabled:cursor-not-allowed disabled:opacity-50">
                      + {kind.label}
                    </button>
                  ))}
                </div>

                {(editing.orderFields ?? []).length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#DCE8ED] px-4 py-5 text-sm text-[#667982]">No service-specific fields are configured. Shared customer, delivery, and message fields remain available.</p>
                ) : (
                  <ol className="space-y-3">
                    {(editing.orderFields ?? []).map((field, index, fields) => (
                      <li key={field.key} className="min-w-0 rounded-xl border border-[#DCE8ED] bg-[#FFFFFF] p-3.5 sm:p-4">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#E4F8FC] text-xs font-bold text-[#087fa1]">{index + 1}</span>
                            <p className="truncate text-sm font-semibold text-[#151515]">{field.label || 'Untitled field'}</p>
                          </div>
                          <div className="flex items-center gap-1">
                            <button type="button" aria-label={`Move ${field.label} up`} disabled={index === 0 || (editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle')} onClick={() => moveOrderField(index, -1)} className="min-h-10 rounded-lg border border-[#DCE8ED] px-3 text-xs font-medium text-[#536F79] hover:bg-white disabled:opacity-40">↑</button>
                            <button type="button" aria-label={`Move ${field.label} down`} disabled={index === fields.length - 1 || (editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle')} onClick={() => moveOrderField(index, 1)} className="min-h-10 rounded-lg border border-[#DCE8ED] px-3 text-xs font-medium text-[#536F79] hover:bg-white disabled:opacity-40">↓</button>
                            <button type="button" aria-label={`Remove ${field.label}`} disabled={editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle'} onClick={() => removeOrderField(index)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#F1D0C7] px-3 text-xs font-semibold text-[#A43A2B] hover:bg-[#FFF2EF] disabled:cursor-not-allowed disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Remove</button>
                          </div>
                        </div>
                        {editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle' ? (
                          <p className="rounded-lg bg-[#F0FBFD] px-3.5 py-3 text-sm leading-5 text-[#536F79]">Each magnet card’s label, image, and price are managed above in <strong>Customer image options</strong>.</p>
                        ) : <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                          <Field label="Field label"><input required maxLength={80} value={field.label} onChange={(event) => updateOrderField(index, { label: event.target.value })} className={inputClass} /></Field>
                          <Field label="Field type"><select value={field.kind} onChange={(event) => {
                            const kind = event.target.value as ServiceOrderFieldKind;
                            const options = kind === 'select' ? (field.options?.length ? field.options : ['Option 1', 'Option 2']) : undefined;
                            setChoiceDrafts((current) => {
                              const next = { ...current };
                              if (kind === 'select') next[field.key] = (options ?? []).join('\n');
                              else delete next[field.key];
                              return next;
                            });
                            const keepValidation = (kind === 'number' && ['whole-number', 'positive-whole-number'].includes(field.validation ?? ''))
                              || (kind === 'text' && field.validation === 'calendar-year')
                              || (kind === 'date' && field.validation === 'today-or-future');
                            updateOrderField(index, { kind, options, defaultValue: kind === 'select' && options?.includes(field.defaultValue ?? '') ? field.defaultValue : undefined, validation: keepValidation ? field.validation : undefined, min: kind === 'number' ? field.min : undefined, max: kind === 'number' ? field.max : undefined, maxLength: ['text', 'textarea'].includes(kind) ? field.maxLength : undefined, artworkAccept: kind === 'artwork' ? field.artworkAccept ?? 'images' : undefined, maxFileSizeMb: kind === 'artwork' ? field.maxFileSizeMb ?? 5 : undefined });
                          }} className={inputClass}>{ORDER_FIELD_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select></Field>
                          {field.kind !== 'checkbox' && field.kind !== 'artwork' && field.kind !== 'date' && <Field label="Placeholder"><input maxLength={160} value={field.placeholder ?? ''} onChange={(event) => updateOrderField(index, { placeholder: event.target.value })} className={inputClass} /></Field>}
                          <Field label="Help text"><input maxLength={240} value={field.helperText ?? ''} onChange={(event) => updateOrderField(index, { helperText: event.target.value })} className={inputClass} /></Field>
                          {field.kind === 'select' && <Field label="Dropdown choices (one per line)" className="sm:col-span-2"><textarea rows={3} maxLength={1600} value={choiceDrafts[field.key] ?? (field.options ?? []).join('\n')} onChange={(event) => {
                            setChoiceDrafts((current) => ({ ...current, [field.key]: event.target.value }));
                            setError(null);
                          }} className={`${inputClass} h-auto min-h-20 py-2.5`} /></Field>}
                          {field.kind === 'select' && <Field label="Default choice"><select value={field.defaultValue ?? ''} onChange={(event) => updateOrderField(index, { defaultValue: event.target.value || undefined })} className={inputClass}><option value="">No default</option>{getDropdownChoices(field).map((option) => <option key={option} value={option}>{option}</option>)}</select></Field>}
                          {['text', 'textarea', 'number', 'date'].includes(field.kind) && <Field label="Default value"><input type={field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text'} maxLength={field.kind === 'number' || field.kind === 'date' ? undefined : field.maxLength ?? 500} min={field.kind === 'number' ? field.min : undefined} max={field.kind === 'number' ? field.max : undefined} value={field.defaultValue ?? ''} onChange={(event) => updateOrderField(index, { defaultValue: event.target.value || undefined })} className={inputClass} /></Field>}
                          {field.kind === 'checkbox' && <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-[#DCE8ED] bg-white px-3.5 text-sm font-medium text-[#536F79]"><input type="checkbox" checked={field.defaultValue === 'true'} onChange={(event) => updateOrderField(index, { defaultValue: event.target.checked ? 'true' : 'false' })} className="h-4 w-4 accent-[#0799bf]" />Checked by default</label>}
                          {field.kind === 'number' && <><Field label="Minimum value"><input type="number" value={field.min ?? ''} onChange={(event) => updateOrderField(index, { min: event.target.value === '' ? undefined : Number(event.target.value) })} className={inputClass} /></Field><Field label="Maximum value"><input type="number" value={field.max ?? ''} onChange={(event) => updateOrderField(index, { max: event.target.value === '' ? undefined : Number(event.target.value) })} className={inputClass} /></Field></>}
                          {['text', 'textarea'].includes(field.kind) && <Field label="Maximum characters"><input type="number" min={1} max={500} value={field.maxLength ?? ''} onChange={(event) => updateOrderField(index, { maxLength: event.target.value === '' ? undefined : Math.min(500, Math.max(1, Number(event.target.value))) })} className={inputClass} /></Field>}
                          {(field.kind === 'number' || field.kind === 'text' || field.kind === 'date') && <Field label="Validation rule"><select value={field.validation ?? ''} onChange={(event) => updateOrderField(index, { validation: (event.target.value || undefined) as ServiceOrderField['validation'] })} className={inputClass}><option value="">Standard validation</option>{field.kind === 'number' && <><option value="whole-number">Whole number</option><option value="positive-whole-number">Whole number greater than zero</option></>}{field.kind === 'text' && <option value="calendar-year">Four-digit year</option>}{field.kind === 'date' && <option value="today-or-future">Today or a future date</option>}</select></Field>}
                          {field.kind === 'artwork' && <><Field label="Accepted files"><select value={field.artworkAccept ?? 'images'} onChange={(event) => updateOrderField(index, { artworkAccept: event.target.value as ServiceOrderField['artworkAccept'] })} className={inputClass}><option value="images">Images only</option><option value="documents-and-images">Documents and images</option></select></Field><Field label="Maximum file size (MB)"><input type="number" min={1} max={5} step={1} value={field.maxFileSizeMb ?? 5} onChange={(event) => updateOrderField(index, { maxFileSizeMb: Math.max(1, Math.min(5, Math.round(Number(event.target.value) || 1))) })} className={inputClass} /><span className="mt-1 block text-[11px] text-[#667982]">1–5 MB per upload.</span></Field></>}
                          {index > 0 && fields.slice(0, index).some((parent) => (parent.kind === 'select' || parent.kind === 'checkbox') && !parent.condition) && <>
                            <Field label="Show condition"><select value={field.condition?.fieldKey ?? ''} onChange={(event) => {
                              const parent = fields.slice(0, index).find((candidate) => candidate.key === event.target.value);
                              const conditionValue = parent?.kind === 'checkbox' ? 'true' : parent?.kind === 'select' ? getDropdownChoices(parent)[0] ?? '' : '';
                              updateOrderField(index, { condition: parent ? { fieldKey: parent.key, value: conditionValue } : undefined });
                            }} className={inputClass}><option value="">Always show</option>{fields.slice(0, index).filter((parent) => (parent.kind === 'select' || parent.kind === 'checkbox') && !parent.condition).map((parent) => <option key={parent.key} value={parent.key}>{parent.label}</option>)}</select></Field>
                            {field.condition && <><Field label="When answer is"><select value={field.condition.value} onChange={(event) => updateOrderField(index, { condition: { ...field.condition!, value: event.target.value } })} className={inputClass}>{(fields.find((parent) => parent.key === field.condition?.fieldKey)?.kind === 'checkbox' ? ['true', 'false'] : fields.find((parent) => parent.key === field.condition?.fieldKey)?.kind === 'select' ? getDropdownChoices(fields.find((parent) => parent.key === field.condition?.fieldKey)!) : []).map((option) => <option key={option} value={option}>{option === 'true' ? 'Checked' : option === 'false' ? 'Not checked' : option}</option>)}</select></Field><label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-[#DCE8ED] bg-white px-3.5 text-sm font-medium text-[#536F79]"><input type="checkbox" checked={Boolean(field.condition.requiredWhenMatched)} onChange={(event) => updateOrderField(index, { condition: { ...field.condition!, requiredWhenMatched: event.target.checked || undefined } })} className="h-4 w-4 accent-[#0799bf]" />Required when shown</label></>}
                          </>}
                          {!(editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle') && <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-[#DCE8ED] bg-white px-3.5 text-sm font-medium text-[#536F79]">
                            <input type="checkbox" checked={Boolean(field.required)} onChange={(event) => updateOrderField(index, { required: event.target.checked })} className="h-4 w-4 accent-[#0799bf]" /> Required
                          </label>}
                          {!(editing.id === 'refrigerator-magnets' && field.key === 'magnetStyle') && field.kind !== 'artwork' && fields.some((candidate) => candidate.kind === 'artwork') && <label className="flex min-h-11 items-center gap-2.5 rounded-xl border border-[#DCE8ED] bg-white px-3.5 text-sm font-medium text-[#536F79]"><input type="checkbox" checked={Boolean(field.requiredWithoutArtwork)} onChange={(event) => updateOrderField(index, { requiredWithoutArtwork: event.target.checked || undefined })} className="h-4 w-4 accent-[#0799bf]" />Required only when no artwork is uploaded</label>}
                        </div>}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-[#DCE8ED] px-5 py-4 sm:px-7">
              {error && <div role="alert" className="order-1 w-full rounded-xl border border-[#F2C5B9] bg-[#FFF0EA] px-3 py-2 text-sm text-[#A63A27] sm:order-none sm:mr-auto sm:w-auto sm:max-w-[min(32rem,55%)]">{error}</div>}
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setEditing(null)} className="rounded-full border border-[#DCE8ED] bg-white px-4 py-2.5 text-sm font-medium text-[#536F79] hover:bg-[#F5FAFC]">Cancel</button>
                <button type="submit" disabled={saving || processingServiceImage || Boolean(processingTemplateId) || Boolean(processingOptionId)} className="inline-flex items-center gap-2 rounded-full bg-[#087fa1] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#076d89] disabled:opacity-60">
                  <Check className="h-4 w-4" aria-hidden="true" />{saving ? 'Saving...' : 'Save changes'}
                </button>
              </div>
            </div>
          </form>
        </AdminModal>
      )}
      </div>

      <div
        id="services-setup-panel-shop-hours"
        role="tabpanel"
        aria-labelledby="services-setup-tab-shop-hours"
        hidden={activeTab !== 'shop-hours'}
      >
        <ShopHoursPanel active={activeTab === 'shop-hours'} />
      </div>

    </div>
  );
}

const inputClass = 'mt-1.5 h-11 w-full rounded-xl border border-[#DCE8ED] bg-white px-3.5 text-sm text-[#151515] focus:border-[#0799bf]';

function CurrencyInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="mt-1.5 flex h-11 w-full min-w-0 items-center overflow-hidden rounded-xl border border-[#DCE8ED] bg-white focus-within:border-[#0799bf]">
      <span aria-hidden="true" className="shrink-0 pl-3.5 text-sm font-medium text-[#536F79]">₱</span>
      <input
        {...props}
        type="number"
        className="h-full min-w-0 flex-1 border-0 bg-transparent px-2.5 pr-3.5 text-sm text-[#151515] outline-none focus:border-transparent focus:outline-none focus:ring-0"
      />
    </div>
  );
}

function Field({ label, className = '', children }: { label: string; className?: string; children: ReactNode }) {
  return <label className={className}><span className="block text-xs font-semibold text-[#536F79]">{label}</span>{children}</label>;
}
