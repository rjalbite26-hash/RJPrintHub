export type AdminRole = 'owner' | 'admin' | 'staff';
export type InquiryStatus = 'Pending' | 'Answered' | 'Completed' | 'Cancelled';
export type ClientOrderStatus = 'Pending' | 'In Progress' | 'Done' | 'Completed' | 'Cancelled' | 'Rejected';
export type AuthStage = 'password_ok' | 'pin_ok' | 'mfa_verified';

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  role: AdminRole;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  authStage?: AuthStage;
}

export interface InquiryResponseItem {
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

export interface InquiryOrderFieldAnswer {
  key: string;
  label: string;
  value: string;
}

export interface InquiryItem {
  id: string;
  referenceCode: string;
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
  orderFieldAnswers?: Record<string, InquiryOrderFieldAnswer[]>;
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
  responses: InquiryResponseItem[];
  hasAdminResponse?: boolean;
}

export interface ClientItem {
  id: string;
  fullName: string;
  contactInfo: string;
  notes: string;
  orderItem?: string;
  serviceId?: string;
  quantity?: number;
  totalPrice?: number;
  reservationFee?: number | null;
  orderDate?: string;
  orderStatus?: ClientOrderStatus;
  statusUpdatedAt?: string;
  createdAt: string;
  updatedAt: string;
  inquiryCount?: number;
  referenceCode?: string | null;
  completedOrderCount?: number;
  latestCompletedAt?: string;
  sourceType?: 'online' | 'walk-in' | 'historical';
  sourceTypes?: Array<'online' | 'walk-in' | 'historical' | 'legacy'>;
}

export type WalkInPaymentStatus = 'Paid' | 'Unpaid' | 'Partially Paid';
export type WalkInCompletionStatus = 'Pending' | 'In Progress' | 'Completed';
export type ShopHourDay = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday';

export interface ShopHourItem {
  day: ShopHourDay;
  isOpen: boolean;
  openingTime: string;
  closingTime: string;
}

export interface ShopHoursItem {
  timezone: 'Asia/Manila';
  schedule: ShopHourItem[];
  updatedAt: string;
}

export interface WalkInOrderItem {
  id: string;
  referenceCode: string;
  customerName: string;
  contactNumber: string;
  productService: string;
  quantity: number;
  totalAmount: number;
  paymentStatus: WalkInPaymentStatus | null;
  orderDate: string;
  completionStatus: WalkInCompletionStatus | 'Cancelled';
  statusUpdatedAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  sourceHistoricalLogId?: string | null;
}

export interface OrderTransactionItem {
  id: string;
  source: 'online' | 'walk-in' | 'legacy' | 'historical';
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
  paidAmount: number | null;
  status: 'Pending' | 'In Progress' | 'Completed' | 'Done' | 'Cancelled' | 'Rejected';
  orderDate: string;
  statusUpdatedAt: string;
  completedAt: string | null;
  createdAt: string;
}

export interface ClientDetailProfile {
  email?: string;
  phoneNumber?: string;
  avatarUrl?: string;
  accountStatus: 'Verified' | 'Unverified' | 'Guest' | 'Walk-in' | 'Historical';
  accountCreatedAt?: string;
  addresses: Array<{ label: string; address: string }>;
}

export interface RegisteredUserItem {
  id: string;
  fullName: string;
  email: string;
  phoneNumber: string;
  emailVerified: boolean;
  signInMethod: 'Google' | 'Email and password';
  createdAt: string;
  lastLoginAt: string;
  accountStatus: 'active' | 'banned';
  statusReason?: string | null;
}

export interface ActiveSessionItem {
  id: string;
  adminId: string;
  authStage: AuthStage;
  ipAddress: string;
  userAgent: string;
  lastActiveAt: string;
  expiresAt: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface DashboardPayload {
  counts: {
    total: number;
    pending: number;
    answered: number;
    completed: number;
    totalRevenuePhp: number;
    cancelled: number;
    clients: number;
  };
  dailyVolume: Array<{ date: string; label: string; count: number }>;
  chartSeries?: {
    daily: Array<{ label: string; incoming: number; resolved: number; completed?: number; revenue?: number }>;
    weekly: Array<{ label: string; incoming: number; resolved: number; completed?: number; revenue?: number }>;
    monthly: Array<{ label: string; incoming: number; resolved: number; completed?: number; revenue?: number }>;
  };
  serviceDemand: Array<{ serviceId: string; serviceName: string; count: number }>;
  recentTransactions?: OrderTransactionItem[];
  recentInquiries: InquiryItem[];
}
