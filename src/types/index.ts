export type DepartmentCode =
  | 'CE'
  | 'ME'
  | 'CSE'
  | 'ECE'
  | 'EEE'
  | 'AI & DS'
  | 'RAI'
  | 'B.Design'
  | 'VLSI'
  | 'ICE';

export type AcademicYear = '1st Year' | '2nd Year' | '3rd Year' | '4th Year';

export type ResourceAction = 'Sell' | 'Rent' | 'Donate' | 'Borrow' | 'Exchange';

export type ResourceCondition = 'Like New' | 'Good' | 'Usable';

export type ResourceStatus = 'Available' | 'Sold' | 'Paused' | 'Reserved' | 'Completed';

export type BorrowLifecycleStatus = 'Available' | 'Requested' | 'Borrowed' | 'Returned';

export type PaymentMethod =
  | 'Google Pay (GPay)'
  | 'PhonePe'
  | 'Paytm'
  | 'BHIM / Other UPI'
  | 'Credit / Debit Card'
  | 'Net Banking'
  | 'Cash on Campus Handover'
  | 'Mutual Deal (Settle with Owner)';

export interface DepartmentInfo {
  code: DepartmentCode;
  name: string;
  shortDesc: string;
  accent: string;
  suggestions: string[];
  announcement: string;
}

export type SellerPayoutStatus =
  | 'not_connected'
  | 'pending_kyc'
  | 'under_review'
  | 'needs_clarification'
  | 'activated';

export interface SellerPayoutAccount {
  legalName: string;
  bankAccountLast4?: string;
  ifscCode?: string;
  upiVpa?: string;
  paymentQrImage?: string;
  qrUpdatedAt?: string;
  razorpayAccountId?: string;
  status: SellerPayoutStatus;
  routeVerified: boolean;
  lastCheckedAt?: string;
  statusNote?: string;
}

export interface StudentUser {
  id: string;
  name: string;
  email: string;
  regNo: string;
  phone?: string;
  whatsapp?: string;
  department: DepartmentCode;
  academicYear: AcademicYear;
  semester: string;
  role: 'student' | 'admin';
  verified: boolean;
  greenPoints: number;
  bio?: string;
  payoutAccount?: SellerPayoutAccount;
}

export interface RegisteredAccount extends StudentUser {
  password?: string;
  passwordHash?: string;
  phone: string;
  whatsapp: string;
  createdAt: string;
}

export interface ResourceReview {
  id: string;
  author: string;
  department: DepartmentCode;
  rating: number;
  text: string;
  date: string;
}

export interface ResourceItem {
  id: string;
  name: string;
  description: string;
  category: string;
  images: string[];
  videos?: string[];
  originalPrice: number;
  price: number; // Selling price (for Sell) or weekly/monthly rent rate (for Rent)
  negotiable?: boolean;
  rentPeriodUnit?: 'week' | 'month';
  rentMaxDuration?: string;
  damageFineAmount?: number;
  damageFinePolicy?: string;
  deposit?: number;
  borrowDuration?: string;
  borrowConditions?: string;
  availabilityWindow?: string;
  exchangeFor?: string;
  condition: ResourceCondition;
  department: DepartmentCode;
  academicYear: AcademicYear;
  semester: string;
  quantity: number;
  action: ResourceAction;
  sellerId: string;
  sellerName: string;
  sellerEmail?: string;
  sellerPhone?: string;
  sellerWhatsapp?: string;
  sellerRating: number;
  verified: boolean;
  sellerRouteVerified?: boolean;
  sellerPayoutConfigured?: boolean;
  sellerPaymentQr?: string;
  sellerUpiId?: string;
  sellerQrConfigured?: boolean;
  status: ResourceStatus;
  views: number;
  createdAt: string;
  tags: string[];
  reviews?: ResourceReview[];
}

export interface NegotiationHistoryEntry {
  id: string;
  actorRole: 'buyer' | 'seller';
  actorName: string;
  action: 'Offer' | 'Counter' | 'Accepted' | 'Declined' | 'Purchased';
  price?: number;
  message?: string;
  timestamp: string;
}

export interface NegotiationOffer {
  id: string;
  resourceId: string;
  resourceName: string;
  listedPrice: number;
  offeredPrice: number;
  buyerId?: string;
  buyerName: string;
  buyerEmail?: string;
  buyerPhone?: string;
  buyerWhatsapp?: string;
  buyerDept: DepartmentCode;
  sellerId?: string;
  sellerName: string;
  sellerEmail?: string;
  sellerPhone?: string;
  sellerWhatsapp?: string;
  sellerDept: DepartmentCode;
  message: string;
  status: 'Pending' | 'Accepted' | 'Countered' | 'Declined';
  counterPrice?: number;
  agreedPrice?: number;
  lastActorRole?: 'buyer' | 'seller';
  purchasedTxId?: string;
  history?: NegotiationHistoryEntry[];
  date: string;
}

export interface ResourceRequest {
  id: string;
  title: string;
  description: string;
  category: string;
  department: DepartmentCode;
  academicYear: AcademicYear;
  budget: number;
  condition: string;
  urgency: 'Urgent' | 'Medium' | 'Normal';
  requesterName: string;
  createdAt: string;
  responses: number;
}

export interface StarterPack {
  id: string;
  name: string;
  department: DepartmentCode;
  semester: string;
  items: string[];
  mrp: number;
  price: number;
  savings: number;
}

export interface SeniorMentor {
  id: string;
  name: string;
  department: DepartmentCode;
  year: AcademicYear;
  greenPoints: number;
  itemsShared: number;
  advice: string;
}

export interface CommunityComment {
  id: string;
  author: string;
  text: string;
}

export interface CommunityPost {
  id: string;
  author: string;
  department: DepartmentCode;
  channel: string;
  type: string;
  title: string;
  body: string;
  likes: number;
  comments: CommunityComment[];
  createdAt: string;
}

export type PaymentGatewayStatus =
  | 'Created'
  | 'Pending'
  | 'Pending Verification'
  | 'Paid'
  | 'Failed'
  | 'Cancelled'
  | 'Timed Out'
  | 'Campus Handover';

export type SettlementMode =
  | 'seller_qr_direct'
  | 'razorpay_route_transfer'
  | 'marketplace_escrow'
  | 'campus_handover';

export type SettlementStatus =
  | 'Pending'
  | 'Awaiting Seller Confirmation'
  | 'Confirmed by Seller'
  | 'Transfer Initiated'
  | 'Settled to Seller'
  | 'Awaiting Seller KYC'
  | 'Campus Handover';

export interface PaymentOrder {
  id: string;
  gateway: 'seller_qr' | 'razorpay' | 'campus_handover';
  gatewayOrderId?: string;
  gatewayPaymentId?: string;
  sellerQrImage?: string;
  sellerUpiId?: string;
  upiTransactionRef?: string;
  paymentProofImage?: string;
  qrConfirmedBySeller?: boolean;
  qrConfirmedAt?: string;
  actionType: 'Purchase' | 'Rent' | 'Fine';
  resourceId: string;
  resourceName: string;
  negotiationId?: string;
  fineTxId?: string;
  buyerId: string;
  buyerEmail: string;
  buyerName: string;
  sellerId: string;
  sellerEmail?: string;
  sellerName: string;
  listedPriceInr?: number;
  amountInr: number;
  amountPaise: number;
  paymentMethod: PaymentMethod;
  status: PaymentGatewayStatus;
  settlementSellerId?: string;
  settlementSellerName?: string;
  settlementSellerEmail?: string;
  settlementMode?: SettlementMode;
  settlementStatus?: SettlementStatus;
  settlementNote?: string;
  razorpayAccountId?: string;
  razorpayTransferId?: string;
  failureReason?: string;
  rentDuration?: string;
  rentReturnDate?: string;
  rentMutualNote?: string;
  buyerPhone?: string;
  buyerWhatsapp?: string;
  createdAt: string;
  expiresAt: number;
  paidAt?: string;
  transactionId?: string;
}

export interface CampusTransaction {
  id: string;
  type: 'Purchase' | 'Rent' | 'Donate' | 'Borrow' | 'Exchange';
  resourceId: string;
  resourceName: string;
  fromDept: DepartmentCode;
  toDept: DepartmentCode;
  counterpartName: string;
  buyerId?: string;
  buyerName?: string;
  buyerEmail?: string;
  buyerPhone?: string;
  buyerWhatsapp?: string;
  sellerId?: string;
  sellerName?: string;
  sellerEmail?: string;
  sellerPhone?: string;
  sellerWhatsapp?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;
  paymentProofImage?: string;
  paymentOrderId?: string;
  paymentStatus?: PaymentGatewayStatus;
  settlementSellerId?: string;
  settlementSellerName?: string;
  settlementSellerEmail?: string;
  settlementMode?: SettlementMode;
  settlementStatus?: SettlementStatus;
  settlementNote?: string;
  razorpayAccountId?: string;
  razorpayTransferId?: string;
  negotiationId?: string;
  status: string;
  borrowStatus?: BorrowLifecycleStatus;
  rentDuration?: string;
  returnDate?: string;
  damageReported?: boolean;
  damageNote?: string;
  damageFineAmount?: number;
  damageFineStatus?: 'None' | 'Fine Charged' | 'Paid by Buyer';
  damageFinePaymentMethod?: PaymentMethod;
  damageFinePaymentRef?: string;
  handoverPhoto?: string;
  returnPhoto?: string;
  aiReturnCheck?: AiReturnCheckResult;
  counterOffer?: string;
  note?: string;
  date: string;
  amount: number;
}

export interface MediationMessage {
  id: string;
  senderEmail: string;
  senderName: string;
  senderRole: 'buyer' | 'seller' | 'system';
  text: string;
  suggestedFineAmount?: number;
  timestamp: string;
}

export interface MediationCase {
  id: string;
  transactionId: string;
  resourceId: string;
  resourceName: string;
  resourceCategory: string;
  initialValue: number;
  buyerId?: string;
  buyerEmail: string;
  buyerName: string;
  sellerId?: string;
  sellerEmail: string;
  sellerName: string;
  status: 'Open' | 'Proposed' | 'Agreed' | 'Paid';
  proposedFineAmount?: number;
  proposedByEmail?: string;
  agreedFineAmount?: number;
  messages: MediationMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface AiReturnCheckResult {
  returnedAsGiven: boolean;
  verdict: 'Matches Original Condition' | 'Minor Wear / Check Needed' | 'Damage or Missing Parts Detected';
  similarityScore: number;
  findings: string[];
  summary: string;
  suggestedMutualFineRange: string;
  checkedAt: string;
}

export interface AiImageRecognitionResult {
  name: string;
  category: string;
  condition: ResourceCondition;
  department: DepartmentCode;
  description: string;
  estimatedMrp: number;
  suggestedResalePrice: number;
  detectedItems: string[];
  conditionNotes: string;
}

export interface AiSmartMatchItem {
  resourceId: string;
  matchScore: number;
  reason: string;
  crossDeptHighlight: string;
}

export interface VisitorLog {
  email: string;
  name: string;
  department: DepartmentCode;
  phone?: string;
  whatsapp?: string;
  visitCount: number;
  lastVisitedAt: string;
}

export interface ActiveSessionInfo {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  department: DepartmentCode;
  role: 'student' | 'admin';
  loginAt: string;
  lastActiveAt: number;
  deviceLabel?: string;
}

export interface LoginEvent {
  id: string;
  email: string;
  name: string;
  department: DepartmentCode;
  event: 'register' | 'login' | 'logout' | 'expired';
  timestamp: string;
  deviceLabel?: string;
}

export interface PublicMetrics {
  totalRegisteredUsers: number;
  activeLoggedInUsers: number;
  totalActiveSessions: number;
  totalListings: number;
  totalOrders: number;
}

export interface LeaderboardEntry {
  id: string;
  name: string;
  email: string;
  department: DepartmentCode;
  greenPoints: number;
  verified: boolean;
}

export interface SearchLog {
  id: string;
  userName: string;
  userEmail: string;
  query: string;
  department?: string;
  category?: string;
  timestamp: string;
}

export interface DirectMessage {
  id: string;
  withName: string;
  text: string;
  sender: 'me' | 'them';
  time: string;
}

export interface AppNotification {
  id: string;
  recipientEmail?: string;
  text: string;
  unread: boolean;
  time: string;
}

export interface ModerationReport {
  id: string;
  target: string;
  reason: string;
  status: 'Open' | 'Resolved';
}

export interface CrossDeptMatch {
  id: string;
  request: ResourceRequest;
  resource: ResourceItem;
  summary: string;
}

export interface PaymentCheckoutRequest {
  actionType: 'Purchase' | 'Rent' | 'Fine';
  resourceId: string;
  resourceName: string;
  sellerName?: string;
  sellerEmail?: string;
  sellerDepartment?: DepartmentCode;
  sellerRouteVerified?: boolean;
  sellerPayoutConfigured?: boolean;
  sellerPaymentQr?: string;
  sellerUpiId?: string;
  listedPriceInr?: number;
  amountInr: number;
  paymentMethod: PaymentMethod;
  negotiationId?: string;
  fineTxId?: string;
  rentWeeks?: number;
  rentReturnDate?: string;
  rentMutualNote?: string;
  buyerPhone?: string;
  buyerWhatsapp?: string;
}

export interface SellerPayoutInput {
  legalName: string;
  bankAccountNumber?: string;
  ifscCode?: string;
  upiVpa?: string;
  paymentQrImage?: string;
  razorpayAccountId?: string;
}

