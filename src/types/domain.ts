export type InquiryStatus = 'Pending' | 'Answered' | 'Completed' | 'Cancelled';

export type ServiceCategory = 'print-paper' | 'keepsakes-gifts' | 'engraving-signage' | 'physical-services';

export type ServiceAccent = 'cyan' | 'magenta' | 'yellow';

export type ServiceOrderFieldKind = 'select' | 'text' | 'number' | 'checkbox' | 'date' | 'textarea' | 'artwork';
export type ServiceOrderFieldValidation = 'whole-number' | 'positive-whole-number' | 'calendar-year' | 'today-or-future';

export interface ServiceOrderField {
  key: string;
  label: string;
  kind: ServiceOrderFieldKind;
  options?: string[];
  placeholder?: string;
  required?: boolean;
  requiredWithoutArtwork?: boolean;
  defaultValue?: string;
  helperText?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  validation?: ServiceOrderFieldValidation;
  condition?: { fieldKey: string; value: string; requiredWhenMatched?: boolean };
  artworkAccept?: 'images' | 'documents-and-images';
  maxFileSizeMb?: number;
}

export interface ServiceOrderFieldAnswer {
  key: string;
  label: string;
  value: string;
}

export interface CalendarTemplate {
  id: string;
  name: string;
  imageSrc: string;
  isActive: boolean;
  pricePhp?: number;
  defaultImageSrc?: string;
}

export interface ServiceImageOption {
  id: string;
  fieldKey: string;
  label: string;
  pricePhp: number;
  imageSrc: string;
  defaultImageSrc?: string;
}

export interface ServiceItem {
  id: string;
  slug: string;
  code: string;
  serviceName: string;
  category: ServiceCategory;
  categoryLabel: string;
  accent: ServiceAccent;
  pastelHex: string;
  pricePhp: string;
  basePricePhp?: number | null;
  reservationFeePhp: string;
  reservationFeeAmount?: number | null;
  imageSrc?: string;
  engravingItemImages?: Record<string, string>;
  sintraBoardSizeImages?: Record<string, string>;
  imageOptions?: ServiceImageOption[];
  sizeNote?: string;
  description: string;
  inquiryGuidance: string;
  calendarTemplates?: CalendarTemplate[];
  orderFields?: ServiceOrderField[];
  /** True only when an administrator has saved a service-specific request form. */
  orderFormConfigured?: boolean;
  isActive: boolean;
  isDeleted?: boolean;
}

export interface ChatDraftPayload {
  text: string;
  imageDataUrl?: string;
  quantity?: number;
  serviceNames?: string[];
  orderFieldAnswers?: ServiceOrderFieldAnswer[];
}

export interface CustomerReview {
  id: string;
  author: string;
  initials: string;
  role: string;
  quote: string;
  rating: number;
  avatarUrl?: string;
  createdAt: string;
  isSample?: boolean;
}

export interface ServiceReview {
  id: string;
  serviceId: string;
  authorName: string;
  authorAvatarUrl?: string;
  rating: number;
  reviewText: string;
  photoUrls: string[];
  verifiedPurchase: boolean;
  createdAt: string;
  likeCount?: number;
  likedByViewer?: boolean;
}

export interface Customer {
  id: string;
  fullName: string;
  contactInfo: string;
  notes: string;
  isSample: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InquiryResponse {
  id: string;
  inquiryId: string;
  adminId: string;
  adminDisplayName: string;
  responseText: string;
  respondedAt: string;
  senderRole?: 'admin' | 'customer';
  imageDataUrl?: string;
  attachmentFileName?: string;
}

export interface Inquiry {
  id: string;
  referenceCode: string;
  submissionKey?: string;
  customerId: string | null;
  customerNameSnapshot: string;
  customerContactSnapshot: string;
  customerEmail?: string;
  customerAvatarUrl?: string;
  customerPhoneNumber?: string;
  isCustomerArchived: boolean;
  serviceId: string;
  orderItem?: string;
  message: string;
  orderFieldAnswers?: Record<string, ServiceOrderFieldAnswer[]>;
  status: InquiryStatus;
  adminSeenAt?: string | null;
  quantity?: number;
  reservationFee?: number | null;
  isSample: boolean;
  submittedAt: string;
  updatedAt: string;
  responses: InquiryResponse[];
}

export interface AdminProfile {
  id: string;
  email: string;
  displayName: string;
  role: 'owner' | 'admin' | 'staff';
  avatarDataUrl?: string;
}

export interface AdminSession {
  admin: AdminProfile;
  signedInAt: string;
}

export interface AdminCreateDraft {
  displayName?: string;
  email: string;
  role?: 'owner' | 'admin' | 'staff';
  password: string;
}

export interface CustomerSession {
  id: string;
  fullName: string;
  email: string;
  provider: 'google' | 'email';
  signedInAt: string;
  avatarDataUrl?: string;
  phoneNumber?: string;
  preferredLanguage?: 'en' | 'tl' | null;
  onboardingCompletedAt?: string | null;
  addresses?: Array<CustomerAddress | string>;
  roleTitle?: string;
  defaultServiceId?: string;
}

export interface CustomerAccountProfile {
  provider?: 'google' | 'email';
  phoneNumber?: string | null;
  preferredLanguage?: 'en' | 'tl' | null;
  onboardingCompletedAt?: string | null;
}

export interface ProfileUpdateDraft {
  fullName?: string;
  email?: string;
  phoneNumber?: string;
  preferredLanguage?: 'en' | 'tl' | null;
  onboardingCompletedAt?: string | null;
  avatarDataUrl?: string | null;
  roleTitle?: string;
  defaultServiceId?: string;
}

export interface CustomerAddress {
  id: string;
  label: string;
  address: string;
  latitude: number;
  longitude: number;
  phoneNumber: string;
}

export interface InquiryDraft {
  customerName: string;
  contactInfo: string;
  email?: string;
  serviceId: string;
  message: string;
  submissionKey?: string;
  orderFieldAnswers?: ServiceOrderFieldAnswer[];
  quantity?: number;
  wantsReservation?: boolean;
  reservationFee?: number | null;
  imageDataUrl?: string;
  attachmentFileName?: string;
  attachments?: InquiryAttachmentDraft[];
}

export interface InquiryAttachmentDraft {
  id: string;
  dataUrl: string;
  fileName: string;
}

export interface ClientDraft {
  fullName: string;
  contactInfo: string;
  notes: string;
}

export interface AdminLoginDraft {
  email: string;
  password: string;
}

export interface InquiryFilters {
  search: string;
  status: 'All' | InquiryStatus;
}

export type ValidationErrors<T> = Partial<Record<keyof T, string>>;
