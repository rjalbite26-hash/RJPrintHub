export type AdminRole = 'owner' | 'admin' | 'staff';
export type InquiryStatus = 'Pending' | 'Answered' | 'Completed' | 'Cancelled';
export type ClientOrderStatus = 'Pending' | 'Done' | 'Cancelled';
export type WalkInPaymentStatus = 'Paid' | 'Unpaid' | 'Partially Paid';
export type WalkInCompletionStatus = 'Pending' | 'In Progress' | 'Completed';
export type WalkInRecordCompletionStatus = WalkInCompletionStatus | 'Cancelled';
export type AuthStage = 'password_ok' | 'pin_ok' | 'mfa_verified';
export type CustomerAccountStatus = 'active' | 'banned';

export type ServiceOrderFieldKind = 'select' | 'text' | 'number' | 'checkbox' | 'date' | 'textarea' | 'artwork';
export type ServiceOrderFieldValidation = 'whole-number' | 'positive-whole-number' | 'calendar-year' | 'today-or-future';

export interface ServiceOrderFieldRecord {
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

export interface ServiceOrderFieldAnswerRecord {
  key: string;
  label: string;
  value: string;
}

export interface AdminRecord {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  passwordHash: string;
  pinHash: string;
  totpSecretEncrypted: string | null;
  mfaEnabled: boolean;
  recoveryCodeHashes: string[];
  lastTotpStep: number | null;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  pinFailedAttempts: number;
  pinLockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminSessionRecord {
  id: string;
  adminId: string;
  tokenHash: string;
  csrfTokenHash: string;
  authStage: AuthStage;
  ipAddress: string;
  userAgent: string;
  lastActiveAt: string;
  expiresAt: string;
  reauthVerifiedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CustomerAccountRecord {
  id: string;
  customerId: string | null;
  googleSub: string | null;
  emailVerified?: boolean;
  email: string;
  fullName: string;
  middleName?: string;
  phoneNumber?: string;
  preferredLanguage?: 'en' | 'tl' | null;
  onboardingCompletedAt?: string | null;
  passwordHash?: string;
  termsAcceptedAt?: string;
  avatarUrl?: string;
  lastLoginAt: string;
  createdAt: string;
  accountStatus?: CustomerAccountStatus;
  statusReason?: string | null;
  statusUpdatedAt?: string | null;
}

export interface CustomerAccountRestriction {
  status: 'removed';
  reason: string | null;
}

export interface CustomerSessionRecord {
  id: string;
  customerAccountId: string;
  tokenHash: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface CustomerAddressRecord {
  id: string;
  customerAccountId: string;
  label: string;
  address: string;
  latitude: number;
  longitude: number;
  phoneNumber: string;
  createdAt: string;
}

export interface CustomerAddressInput {
  label: string;
  address: string;
  latitude: number;
  longitude: number;
  phoneNumber: string;
}

export interface CustomerAddressImportResult {
  addresses: CustomerAddressRecord[];
  imported: boolean;
}

export interface CustomerEmailOtpRecord {
  email: string;
  codeHash: string;
  expiresAt: string;
  purpose?: 'signup' | 'password_reset' | 'email_change';
  payload?: Record<string, string>;
}

export interface ServiceRecord {
  id: string;
  serviceName: string;
  description: string;
  isActive: boolean;
  slug?: string;
  code?: string;
  category?: string;
  categoryLabel?: string;
  accent?: string;
  pastelHex?: string;
  pricePhp?: string;
  basePricePhp?: number | null;
  reservationFeePhp?: string;
  reservationFeeAmount?: number | null;
  imageSrc?: string;
  engravingItemImages?: Record<string, string>;
  sintraBoardSizeImages?: Record<string, string>;
  imageOptions?: Array<{ id: string; fieldKey: string; label: string; pricePhp: number; imageSrc: string; defaultImageSrc?: string }>;
  sizeNote?: string;
  inquiryGuidance?: string;
  calendarTemplates?: Array<{ id: string; name: string; imageSrc: string; isActive: boolean; pricePhp?: number; defaultImageSrc?: string }>;
  orderFields?: ServiceOrderFieldRecord[];
  orderFormConfigured?: boolean;
  isDeleted?: boolean;
}

export interface CustomerRecord {
  id: string;
  fullName: string;
  contactInfo: string;
  notes: string;
  orderItem?: string;
  quantity?: number;
  totalPrice?: number;
  reservationFee?: number | null;
  orderDate?: string;
  orderStatus?: ClientOrderStatus;
  statusUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WalkInOrderRecord {
  id: string;
  referenceCode: string;
  customerName: string;
  contactNumber: string;
  productService: string;
  quantity: number;
  totalAmount: number;
  paymentStatus: WalkInPaymentStatus | null;
  orderDate: string;
  completionStatus: WalkInRecordCompletionStatus;
  statusUpdatedAt: string;
  completedAt: string | null;
  idempotencyKey: string;
  createdByAdminId: string | null;
  sourceHistoricalLogId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type OrderTransactionSource = 'online' | 'walk-in' | 'legacy' | 'historical';
export type OrderTransactionStatus = 'Pending' | 'In Progress' | 'Completed' | 'Cancelled';

/** One normalized order row shared by the admin dashboard, records, and logs. */
export interface OrderTransactionRecord {
  id: string;
  source: OrderTransactionSource;
  sourceHistoricalLogId?: string | null;
  customerId: string | null;
  customerKey?: string;
  customerName: string;
  contactInfo: string;
  customerEmail?: string;
  serviceId?: string;
  referenceCode: string;
  orderItem: string;
  quantity: number;
  totalAmount: number | null;
  paymentStatus: WalkInPaymentStatus | null;
  /** Only populated when a payment amount is actually recorded. */
  paidAmount: number | null;
  status: OrderTransactionStatus;
  orderDate: string;
  statusUpdatedAt: string;
  completedAt: string | null;
  createdAt: string;
}

export interface HistoricalOrderRecord {
  id: string;
  referenceCode: string;
  customerKey: string;
  customerName: string;
  orderItem: string;
  quantity: number;
  totalAmount: number;
  orderDate: string;
  status: OrderTransactionStatus;
  paymentStatus: WalkInPaymentStatus | null;
  paidAmount: number | null;
  recordSource?: 'historical' | 'walk-in';
  walkInId?: string | null;
  contactNumber?: string;
  statusUpdatedAt?: string;
  completedAt?: string | null;
  updatedAt?: string;
  createdAt: string;
}

export const SHOP_HOUR_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export type ShopHourDayName = (typeof SHOP_HOUR_DAYS)[number];

export interface ShopHourDayRecord {
  day: ShopHourDayName;
  isOpen: boolean;
  openingTime: string;
  closingTime: string;
}

export interface ShopHoursRecord {
  timezone: 'Asia/Manila';
  schedule: ShopHourDayRecord[];
  updatedAt: string;
}

export interface InquiryResponseRecord {
  id: string;
  inquiryId: string;
  adminId: string | null;
  adminDisplayName: string;
  senderRole: 'admin' | 'customer';
  responseText: string;
  imageDataUrl?: string;
  attachmentFileName?: string;
  respondedAt: string;
}

export interface InquiryRecord {
  id: string;
  referenceCode: string;
  submissionKey?: string;
  customerId: string | null;
  customerNameSnapshot: string;
  customerContactSnapshot: string;
  customerEmail?: string;
  customerAvatarUrl?: string;
  customerPhoneNumber?: string;
  customerAddresses?: Array<{ label: string; address: string }>;
  isCustomerArchived: boolean;
  serviceId: string;
  orderItem?: string;
  message: string;
  orderFieldAnswers?: Record<string, ServiceOrderFieldAnswerRecord[]>;
  quantity?: number;
  totalPrice?: number;
  reservationFee?: number | null;
  adminSeenAt?: string | null;
  acceptedAt?: string | null;
  archivedToHistory?: boolean;
  isArchived?: boolean;
  isBlocked?: boolean;
  status: InquiryStatus;
  submittedAt: string;
  completedAt?: string | null;
  updatedAt: string;
  /** List endpoints may include this summary flag without returning every reply. */
  hasAdminResponse?: boolean;
  responses: InquiryResponseRecord[];
}

export interface ActivityLogRecord {
  id: string;
  actorType: 'admin' | 'customer' | 'system';
  actorId: string | null;
  actorIdentity: string;
  category: string;
  action: string;
  description: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface SecurityLogRecord {
  id: string;
  eventType: string;
  severity: 'info' | 'warn' | 'critical';
  actorIdentity: string;
  ipAddress: string;
  description: string;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface ReviewRecord {
  id: string;
  author: string;
  initials: string;
  role: string;
  quote: string;
  rating: number;
  avatarUrl?: string;
  createdAt: string;
}

export interface ServiceReviewRecord {
  id: string;
  inquiryId: string;
  customerAccountId: string | null;
  serviceId: string;
  authorName: string;
  authorAvatarUrl?: string;
  rating: number;
  reviewText: string;
  photoUrls: string[];
  createdAt: string;
}

export interface ServiceReviewLikeSummary {
  reviewId: string;
  likeCount: number;
  likedByViewer: boolean;
}

export interface BlogPhotoRecord {
  id: string;
  imageUrl: string;
  caption: string;
  altText: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BlogPostOverrideRecord {
  postId: string;
  title: string | null;
  category: string | null;
  readTime: string | null;
  summary: string | null;
  imageUrl: string | null;
  photoAlt: string | null;
  photoCaption: string | null;
  imageHidden: boolean;
  isCustom: boolean;
  serviceId: string | null;
  points: string[];
  deleted: boolean;
  updatedAt: string;
}

export interface BackendStore {
  getServices(): Promise<ServiceRecord[]>;
  getServiceOverrides(): Promise<ServiceRecord[]>;
  savePublicImage(folder: string, imageDataUrl: string): Promise<string>;
  deletePublicImage(imageUrl: string): Promise<void>;
  listBlogPhotos(publishedOnly?: boolean): Promise<BlogPhotoRecord[]>;
  createBlogPhoto(input: { imageUrl: string; caption: string; altText: string; published: boolean }): Promise<BlogPhotoRecord>;
  setBlogPhotoPublished(id: string, published: boolean): Promise<BlogPhotoRecord | null>;
  deleteBlogPhoto(id: string): Promise<BlogPhotoRecord | null>;
  listBlogPostOverrides(): Promise<BlogPostOverrideRecord[]>;
  saveBlogPostOverride(post: BlogPostOverrideRecord): Promise<BlogPostOverrideRecord>;
  saveServiceOverride(service: ServiceRecord): Promise<void>;
  getShopHours(): Promise<ShopHoursRecord>;
  saveShopHours(schedule: ShopHourDayRecord[], updatedByAdminId: string): Promise<ShopHoursRecord>;
  listAdmins(): Promise<AdminRecord[]>;
  listCustomerAccounts(search?: string): Promise<CustomerAccountRecord[]>;
  countNewCustomerAccounts(since: string | null): Promise<number>;
  getUserManagementSeenAt(adminId: string): Promise<string | null>;
  markUserManagementSeen(adminId: string, seenAt: string): Promise<void>;
  setCustomerAccountStatus(id: string, status: CustomerAccountStatus, reason: string | null): Promise<CustomerAccountRecord | null>;
  removeCustomerAccount(id: string): Promise<CustomerAccountRecord | null>;
  findRemovedCustomerRestriction(input: { email?: string; googleSub?: string; sessionTokenHash?: string }): Promise<CustomerAccountRestriction | null>;
  linkCustomerAccountToCustomer(email: string, customerId: string): Promise<void>;
  findAdminByEmail(email: string): Promise<AdminRecord | null>;
  findAdminById(id: string): Promise<AdminRecord | null>;
  upsertProvisionedAdmin(admin: Omit<AdminRecord, 'id' | 'createdAt'> & { id?: string }): Promise<AdminRecord>;
  updateAdminSecurity(id: string, patch: Partial<AdminRecord>): Promise<void>;
  createSession(session: Omit<AdminSessionRecord, 'id' | 'createdAt'>): Promise<AdminSessionRecord>;
  findSessionByTokenHash(tokenHash: string): Promise<AdminSessionRecord | null>;
  updateSession(id: string, patch: Partial<AdminSessionRecord>): Promise<AdminSessionRecord | null>;
  listAdminSessions(adminId?: string): Promise<AdminSessionRecord[]>;
  hasOnlineAdminSession(input: { now: string; activeAfter: string }): Promise<boolean>;
  revokeSession(id: string): Promise<void>;
  revokeAllOtherSessions(adminId: string, exceptSessionId: string): Promise<number>;
  upsertGoogleCustomer(input: {
    googleSub: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<CustomerAccountRecord>;
  findCustomerAccountById(id: string): Promise<CustomerAccountRecord | null>;
  findCustomerAccountByEmail(email: string): Promise<CustomerAccountRecord | null>;
  findCustomerAccountByGoogleSub(googleSub: string): Promise<CustomerAccountRecord | null>;
  updateCustomerEmailVerified(email: string): Promise<void>;
  updateCustomerOnboarding(input: {
    email: string;
    preferredLanguage?: 'en' | 'tl';
    phoneNumber?: string;
    onboardingCompletedAt?: string;
  }): Promise<void>;
  updateCustomerProfileById(
    customerAccountId: string,
    patch: { fullName?: string; email?: string; phoneNumber?: string | null; avatarUrl?: string | null },
  ): Promise<CustomerAccountRecord | null>;
  createPasswordCustomer(input: {
    email: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    phoneNumber?: string;
    passwordHash: string;
  }): Promise<CustomerAccountRecord>;
  updateCustomerPassword(email: string, passwordHash: string): Promise<boolean>;
  listCustomerAddresses(customerAccountId: string): Promise<CustomerAddressRecord[]>;
  createCustomerAddress(customerAccountId: string, input: CustomerAddressInput): Promise<CustomerAddressRecord>;
  deleteCustomerAddress(customerAccountId: string, addressId: string): Promise<boolean>;
  importCustomerAddresses(customerAccountId: string, addresses: CustomerAddressInput[]): Promise<CustomerAddressImportResult>;
  createCustomerSession(session: Omit<CustomerSessionRecord, 'id' | 'createdAt'>): Promise<CustomerSessionRecord>;
  revokeCustomerSessionsForAccount(customerAccountId: string): Promise<void>;
  findCustomerSessionByTokenHash(tokenHash: string): Promise<CustomerSessionRecord | null>;
  updateCustomerSession(id: string, patch: Partial<CustomerSessionRecord>): Promise<CustomerSessionRecord | null>;
  revokeCustomerSession(id: string): Promise<void>;
  saveCustomerEmailOtp(input: CustomerEmailOtpRecord): Promise<void>;
  getCustomerEmailOtp(email: string): Promise<CustomerEmailOtpRecord | null>;
  consumeCustomerEmailOtp(email: string, codeHash: string): Promise<boolean>;
  updateCustomerAvatar(input: {
    email?: string;
    fullName?: string;
    avatarUrl: string | null;
  }): Promise<void>;
  createInquiry(input: {
    customerName: string;
    contactInfo: string;
    email?: string;
    serviceId: string;
    message: string;
    referenceCode?: string;
    submissionKey?: string;
    avatarUrl?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    wantsReservation?: boolean;
    imageDataUrl?: string;
    attachmentFileName?: string;
    orderFieldAnswers?: ServiceOrderFieldAnswerRecord[];
  }): Promise<InquiryRecord>;
  listInquiries(filters?: { search?: string; status?: 'All' | InquiryStatus }): Promise<InquiryRecord[]>;
  /** Customer-scoped request history; list payloads can omit attachment bodies. */
  listCustomerInquiries(input: { email: string; customerId?: string | null; includeAttachments?: boolean }): Promise<InquiryRecord[]>;
  /** Lightweight rows for lists and dashboards; attachment bodies are excluded. */
  listInquirySummaries(filters?: { search?: string; status?: 'All' | InquiryStatus; serviceId?: string; includeResponses?: boolean }): Promise<InquiryRecord[]>;
  getInquiryById(id: string, options?: { includeAttachments?: boolean }): Promise<InquiryRecord | null>;
  getInquiryByRef(ref: string): Promise<InquiryRecord | null>;
  findCustomerInquiry(input: { email?: string; name?: string; contact?: string; serviceId?: string }): Promise<InquiryRecord | null>;
  getTotalInquirySubmissions(): Promise<number>;
  getCompletedInquiryCount(): Promise<number>;
  updateInquiryStatus(id: string, status: InquiryStatus): Promise<InquiryRecord | null>;
  markInquirySeen(id: string): Promise<InquiryRecord | null>;
  acceptInquiry(id: string): Promise<{ inquiry: InquiryRecord; client: CustomerRecord | null } | null>;
  archiveInquiryToHistory(id: string): Promise<InquiryRecord | null>;
  setInquiryArchive(id: string, archived: boolean): Promise<InquiryRecord | null>;
  setInquiryBlock(id: string, blocked: boolean): Promise<InquiryRecord | null>;
  deleteInquiry(id: string): Promise<boolean>;
  isCustomerBlocked(input: { email?: string; name?: string; contact?: string }): Promise<boolean>;
  setInquiryReservation(id: string, reservationFee: number | null): Promise<InquiryRecord | null>;
  addInquiryResponse(input: {
    inquiryId: string;
    responseId?: string;
    currentInquiry?: InquiryRecord;
    adminId: string | null;
    adminDisplayName: string;
    senderRole: 'admin' | 'customer';
    responseText: string;
    imageDataUrl?: string;
    attachmentFileName?: string;
    nextStatus?: InquiryStatus;
  }): Promise<{ inquiry: InquiryRecord; response: InquiryResponseRecord } | null>;
  deleteAllMessageHistory(): Promise<{ deletedCount: number }>;
  listClients(search?: string): Promise<CustomerRecord[]>;
  listOrderTransactions(): Promise<OrderTransactionRecord[]>;
  deleteOrderTransaction(id: string): Promise<OrderTransactionRecord | null>;
  deleteOrderTransactions(ids: string[]): Promise<OrderTransactionRecord[]>;
  listWalkInOrders(input?: { search?: string; page?: number; pageSize?: number }): Promise<{ orders: WalkInOrderRecord[]; total: number }>;
  getWalkInOrderById(id: string): Promise<WalkInOrderRecord | null>;
  createWalkInOrder(input: Omit<WalkInOrderRecord, 'id' | 'referenceCode' | 'createdAt' | 'updatedAt' | 'statusUpdatedAt' | 'completedAt'>): Promise<WalkInOrderRecord>;
  updateWalkInOrder(id: string, input: Partial<Pick<WalkInOrderRecord, 'customerName' | 'contactNumber' | 'productService' | 'quantity' | 'totalAmount' | 'paymentStatus' | 'orderDate' | 'completionStatus'>>): Promise<WalkInOrderRecord | null>;
  deleteWalkInOrder(id: string): Promise<boolean>;
  getClientById(id: string): Promise<CustomerRecord | null>;
  getClientInquiries(clientId: string): Promise<InquiryRecord[]>;
  createClient(input: {
    fullName: string;
    contactInfo: string;
    notes: string;
    orderItem?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    orderDate?: string;
    orderStatus?: ClientOrderStatus;
  }): Promise<CustomerRecord>;
  updateClient(
    id: string,
    input: {
      fullName: string;
      contactInfo: string;
      notes: string;
      orderItem?: string;
      quantity?: number;
      totalPrice?: number;
      reservationFee?: number | null;
      orderDate?: string;
      orderStatus?: ClientOrderStatus;
    },
  ): Promise<CustomerRecord | null>;
  deleteClient(id: string): Promise<{ deletedClientId: string; archivedInquiryCount: number } | null>;
  appendActivityLog(log: Omit<ActivityLogRecord, 'id' | 'createdAt'>): Promise<ActivityLogRecord>;
  listActivityLogs(filters?: {
    search?: string;
    category?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: ActivityLogRecord[]; total: number }>;
  appendSecurityLog(log: Omit<SecurityLogRecord, 'id' | 'createdAt'>): Promise<SecurityLogRecord>;
  listSecurityLogs(filters?: {
    search?: string;
    severity?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: SecurityLogRecord[]; total: number }>;
  incrementRateLimit(key: string, windowSeconds: number): Promise<{ count: number; resetAt: string }>;
  getRateLimit(key: string): Promise<{ count: number; resetAt: string } | null>;
  deleteRateLimit(key: string): Promise<void>;
  listReviews(): Promise<ReviewRecord[]>;
  createReview(input: {
    author: string;
    initials: string;
    role: string;
    quote: string;
    rating: number;
    avatarUrl?: string;
  }): Promise<ReviewRecord>;
  listServiceReviews(serviceId?: string): Promise<ServiceReviewRecord[]>;
  getServiceReviewLikeSummaries(voterHash: string | null): Promise<ServiceReviewLikeSummary[]>;
  setServiceReviewLike(reviewId: string, voterHash: string, liked: boolean): Promise<ServiceReviewLikeSummary | null>;
  listCustomerServiceReviews(customerAccountId: string): Promise<ServiceReviewRecord[]>;
  getServiceReviewByInquiry(inquiryId: string): Promise<ServiceReviewRecord | null>;
  createServiceReview(input: Omit<ServiceReviewRecord, 'id' | 'createdAt'>): Promise<ServiceReviewRecord>;
  updateServiceReview(
    reviewId: string,
    customerAccountId: string,
    input: Pick<ServiceReviewRecord, 'rating' | 'reviewText' | 'photoUrls'>,
  ): Promise<ServiceReviewRecord | null>;
}
