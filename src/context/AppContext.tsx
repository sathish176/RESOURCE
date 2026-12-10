import React, { createContext, useContext, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  DEPARTMENTS,
  CATEGORIES as INITIAL_CATEGORIES,
  isPsgCollegeEmail,
  isCreatorEmail,
  isMainCreatorEmail,
  COLLEGE_INFO,
  MAIN_CREATOR,
} from '../data/mockData';
import type {
  StudentUser,
  ResourceItem,
  ResourceRequest,
  CommunityPost,
  CampusTransaction,
  DirectMessage,
  AppNotification,
  ModerationReport,
  CrossDeptMatch,
  NegotiationOffer,
  SearchLog,
  PaymentMethod,
  PaymentOrder,
  MediationCase,
  PublicMetrics,
  LeaderboardEntry,
  DepartmentCode,
  AcademicYear,
  ResourceAction,
  ResourceCondition,
  ResourceStatus,
  BorrowLifecycleStatus,
  AiReturnCheckResult,
  PaymentCheckoutRequest,
} from '../types';

const PREFS_STORAGE_KEY = 'resource_psgitech_ui_prefs_v1';
const AUTH_TOKEN_STORAGE_KEY = 'resource_auth_token_v1';

function loadStoredAuthToken(): string | null {
  try {
    try {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors
    }
    const val = sessionStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function saveStoredAuthToken(token: string | null | undefined) {
  try {
    try {
      localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
      // Ignore cleanup errors
    }
    if (token && token.trim()) {
      sessionStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token.trim());
    } else {
      sessionStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

interface AddResourceInput {
  id?: string;
  name: string;
  description: string;
  category: string;
  images?: string[];
  videos?: string[];
  originalPrice: number;
  price: number;
  negotiable?: boolean;
  rentPeriodUnit?: 'week' | 'month';
  rentMaxDuration?: string;
  damageFineAmount?: number;
  damageFinePolicy?: string;
  sellerPhone?: string;
  sellerWhatsapp?: string;
  condition: ResourceCondition;
  department: DepartmentCode;
  academicYear: AcademicYear;
  semester: string;
  quantity: number;
  action: ResourceAction;
  borrowDuration?: string;
  borrowConditions?: string;
  availabilityWindow?: string;
  deposit?: number;
  exchangeFor?: string;
}

interface RegisterInput {
  name: string;
  email: string;
  regNo: string;
  password: string;
  phone: string;
  whatsapp: string;
  department: DepartmentCode;
  academicYear: AcademicYear;
  semester: string;
}

export interface CreatePaymentOrderPayload {
  actionType: 'Purchase' | 'Rent' | 'Fine';
  resourceId: string;
  paymentMethod: PaymentMethod;
  negotiationId?: string;
  fineTxId?: string;
  rentalDays?: number;
  rentWeeks?: number;
  rentReturnDate?: string;
  rentMutualNote?: string;
  buyerPhone?: string;
  buyerWhatsapp?: string;
}

export interface CreatePaymentOrderResult {
  ok: boolean;
  reused?: boolean;
  error?: string;
  order?: PaymentOrder;
}

interface ScopedServerState {
  metrics?: PublicMetrics;
  resources?: ResourceItem[];
  requests?: ResourceRequest[];
  posts?: CommunityPost[];
  categories?: string[];
  announcement?: string;
  leaderboard?: LeaderboardEntry[];
  transactions?: CampusTransaction[];
  negotiations?: NegotiationOffer[];
  paymentOrders?: PaymentOrder[];
  mediationCases?: MediationCase[];
  notifications?: AppNotification[];
  messages?: DirectMessage[];
}

interface AppContextValue {
  user: StudentUser | null;
  sessionChecked: boolean;
  setUser: React.Dispatch<React.SetStateAction<StudentUser | null>>;
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  refreshState: () => Promise<void>;
  isCreator: boolean;
  isMainCreator: boolean;
  publicMetrics: PublicMetrics;
  leaderboard: LeaderboardEntry[];
  resources: ResourceItem[];
  requests: ResourceRequest[];
  posts: CommunityPost[];
  categories: string[];
  wishlist: string[];
  recentlyViewed: string[];
  transactions: CampusTransaction[];
  negotiations: NegotiationOffer[];
  paymentOrders: PaymentOrder[];
  mediationCases: MediationCase[];
  messages: DirectMessage[];
  notifications: AppNotification[];
  blockedUsers: string[];
  announcement: string;
  updateAnnouncement: (text: string) => Promise<void>;
  crossDepartmentMatches: CrossDeptMatch[];
  departmentStats: Array<{
    code: DepartmentCode;
    name: string;
    shortDesc: string;
    accent: string;
    suggestions: string[];
    announcement: string;
    count: number;
    donatedCount: number;
  }>;
  recommendedForMyDept: ResourceItem[];
  recommendedAcrossCampus: ResourceItem[];
  toast: { msg: string; type: 'success' | 'error'; id: number } | null;
  showToast: (msg: string, type?: 'success' | 'error') => void;
  authModalOpen: boolean;
  setAuthModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  toggleWishlist: (id: string) => void;
  trackView: (id: string) => void;
  recordSearchLog: (query: string, department?: string, category?: string) => void;
  addOrUpdateResource: (form: AddResourceInput) => Promise<boolean>;
  updateResourceStatus: (id: string, status: ResourceStatus) => Promise<void>;
  deleteResource: (id: string) => Promise<void>;
  createTransaction: (
    resource: ResourceItem,
    type: 'Donate' | 'Borrow' | 'Exchange',
    extra?: {
      note?: string;
      counterOffer?: string;
      returnDate?: string;
      buyerPhone?: string;
      buyerWhatsapp?: string;
    }
  ) => Promise<boolean>;
  updateTransactionStatus: (txId: string, status: string, borrowStatus?: BorrowLifecycleStatus) => Promise<void>;
  updateTransactionReturnCheck: (
    txId: string,
    updates: {
      handoverPhoto?: string;
      returnPhoto?: string;
      aiReturnCheck?: AiReturnCheckResult;
    }
  ) => Promise<void>;
  chargeDamageFine: (txId: string, fineAmount: number, damageNote: string) => Promise<boolean>;
  confirmHandover: (txId: string) => Promise<boolean>;
  rejectHandover: (txId: string) => Promise<boolean>;
  confirmReturn: (txId: string) => Promise<boolean>;
  createPaymentOrder: (payload: CreatePaymentOrderPayload) => Promise<CreatePaymentOrderResult>;
  cancelPaymentOrder: (orderId: string) => Promise<void>;
  quickCheckoutRequest: PaymentCheckoutRequest | null;
  openQuickCheckout: (
    item: ResourceItem,
    options?: {
      negotiationId?: string;
      amountInr?: number;
      rentalDays?: number;
      rentWeeks?: number;
      rentReturnDate?: string;
      rentMutualNote?: string;
      paymentMethod?: PaymentMethod;
      buyerPhone?: string;
      buyerWhatsapp?: string;
    }
  ) => void;
  closeQuickCheckout: () => void;
  submitNegotiation: (
    resource: ResourceItem,
    offeredPrice: number,
    message: string,
    buyerPhone?: string,
    buyerWhatsapp?: string
  ) => Promise<boolean>;
  respondNegotiation: (
    negId: string,
    status: NegotiationOffer['status'],
    counterPrice?: number,
    message?: string
  ) => Promise<boolean>;
  initiateMediation: (transactionId: string) => Promise<MediationCase | null>;
  sendMediationMessage: (caseId: string, text: string, suggestedFineAmount?: number) => Promise<boolean>;
  acceptMediationFine: (caseId: string, amount?: number) => Promise<boolean>;
  addReview: (resourceId: string, rating: number, text: string) => Promise<void>;
  addRequest: (reqForm: Omit<ResourceRequest, 'id' | 'requesterName' | 'createdAt' | 'responses'>) => Promise<void>;
  respondToRequest: (reqId: string) => Promise<void>;
  addPost: (postForm: { title: string; body: string; channel: string; type: string }) => Promise<void>;
  likePost: (postId: string) => Promise<void>;
  addComment: (postId: string, text: string) => Promise<void>;
  sendMessage: (withName: string, text: string) => Promise<void>;
  blockUser: (name: string) => void;
  addReport: (target: string, reason: string) => Promise<void>;
  resolveReport: (id: string) => Promise<void>;
  addCategory: (name: string) => Promise<void>;
  deleteCategory: (name: string) => Promise<void>;
  editPost: (postId: string, updates: { title: string; body: string; channel?: string }) => Promise<boolean>;
  deletePost: (postId: string) => Promise<boolean>;
  deleteComment: (postId: string, commentId: string) => Promise<boolean>;
  toggleBanUser: (email: string, banned: boolean, banReason?: string) => Promise<boolean>;
  deleteUserAccount: (email: string) => Promise<boolean>;
  adminUpdateTransaction: (
    txId: string,
    updates: { status?: string; borrowStatus?: BorrowLifecycleStatus; damageFineStatus?: CampusTransaction['damageFineStatus']; note?: string }
  ) => Promise<boolean>;
  adminUpdateMediation: (
    caseId: string,
    updates: { status?: MediationCase['status']; agreedFineAmount?: number; note?: string }
  ) => Promise<boolean>;
  updateAccountDetails: (
    targetEmail: string,
    updates: Partial<{
      name: string;
      regNo: string;
      department: DepartmentCode;
      academicYear: AcademicYear;
      semester: string;
      phone: string;
      whatsapp: string;
      greenPoints: number;
      verified: boolean;
      password: string;
      bio: string;
    }>
  ) => Promise<boolean>;
  markNotificationsRead: () => void;
  loggedInMembersCount: number;
  totalRegisteredUsers: number;
  storageStatus: 'connected' | 'not connected' | null;
  registerAccount: (form: RegisterInput) => Promise<{ ok: boolean; error?: string; alreadyExists?: boolean }>;
  loginWithPassword: (email: string, password: string) => Promise<{ ok: boolean; error?: string; notRegistered?: boolean }>;
  requestPasswordReset: (email: string) => Promise<{ ok: boolean; message?: string; error?: string }>;
  resetPasswordWithCode: (email: string, code: string, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  logoutUser: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export async function readJsonSafe<T = Record<string, unknown>>(res: Response): Promise<T | null> {
  const ct = String(res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('application/json')) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const loadUiPrefs = () => {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };
  const prefs = useMemo(() => loadUiPrefs(), []);

  // HttpOnly browser session cookie from server + sessionStorage bearer token for same-tab reloads only
  const authTokenRef = useRef<string | null>(loadStoredAuthToken());

  const [user, setUser] = useState<StudentUser | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [storageStatus, setStorageStatus] = useState<'connected' | 'not connected' | null>(null);

  const [publicMetrics, setPublicMetrics] = useState<PublicMetrics>({
    totalRegisteredUsers: 0,
    activeLoggedInUsers: 0,
    onlineNowUsers: 0,
    signedInTodayUsers: 0,
    totalActiveSessions: 0,
    totalListings: 0,
    totalOrders: 0,
  });
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [resources, setResources] = useState<ResourceItem[]>([]);
  const [requests, setRequests] = useState<ResourceRequest[]>([]);
  const [posts, setPosts] = useState<CommunityPost[]>([]);
  const [categories, setCategories] = useState<string[]>(INITIAL_CATEGORIES);
  const [transactions, setTransactions] = useState<CampusTransaction[]>([]);
  const [negotiations, setNegotiations] = useState<NegotiationOffer[]>([]);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrder[]>([]);
  const [mediationCases, setMediationCases] = useState<MediationCase[]>([]);
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [quickCheckoutRequest, setQuickCheckoutRequest] = useState<PaymentCheckoutRequest | null>(null);
  const [announcement, setAnnouncement] = useState<string>(
    'Exclusively for PSG Institute of Technology and Applied Research (@psgitech.ac.in) · Announcement: Online Payment is Coming Soon! · Cash on Campus Handover & Direct Phone/WhatsApp Contact.'
  );

  // Local non-sensitive UI preferences
  const [wishlist, setWishlist] = useState<string[]>(Array.isArray(prefs?.wishlist) ? prefs.wishlist : []);
  const [recentlyViewed, setRecentlyViewed] = useState<string[]>(
    Array.isArray(prefs?.recentlyViewed) ? prefs.recentlyViewed : []
  );
  const [blockedUsers, setBlockedUsers] = useState<string[]>(
    Array.isArray(prefs?.blockedUsers) ? prefs.blockedUsers : []
  );

  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error'; id: number } | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const isCreator = isCreatorEmail(user?.email);
  const isMainCreator = isMainCreatorEmail(user?.email);

  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    const id = Date.now() + Math.random();
    setToast({ msg, type, id });
    window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 3800);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({ wishlist, recentlyViewed, blockedUsers })
      );
    } catch {
      // Ignore storage errors
    }
  }, [wishlist, recentlyViewed, blockedUsers]);

  const apiFetch = useCallback(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers || {});
    headers.set('X-Requested-With', 'RE-SOURCE');
    if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (authTokenRef.current && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${authTokenRef.current}`);
    }
    return fetch(input, {
      ...init,
      headers,
      credentials: 'include',
    });
  }, []);

  const fetchJsonWithRetry = useCallback(
    async <T = Record<string, unknown>>(
      input: RequestInfo | URL,
      init: RequestInit = {},
      retries = 2
    ): Promise<{ res: Response | null; data: T | null; networkError?: string }> => {
      let lastError = 'Connection interrupted. Please try again.';
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await apiFetch(input, init);
          if (res.status >= 502 && res.status <= 504 && attempt < retries) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
            continue;
          }
          const data = await readJsonSafe<T>(res);
          if (!data) {
            if (res.status !== 404 && attempt < retries) {
              await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
              continue;
            }
            return {
              res,
              data: null,
              networkError:
                res.status === 404
                  ? 'API endpoint unreachable (HTTP 404). Make sure you are opening the live app server URL and refresh the page.'
                  : `Unexpected server response (HTTP ${res.status}). Please refresh the page and try again.`,
            };
          }
          return { res, data };
        } catch (err) {
          lastError =
            err instanceof Error && err.message && !/failed to fetch/i.test(err.message)
              ? err.message
              : 'Server connection interrupted. Please retry.';
          if (attempt < retries) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
            continue;
          }
        }
      }
      return { res: null, data: null, networkError: lastError };
    },
    [apiFetch]
  );

  const applyServerState = useCallback((serverState?: ScopedServerState) => {
    if (!serverState) return;
    if (serverState.metrics) setPublicMetrics(serverState.metrics);
    if (Array.isArray(serverState.resources)) setResources(serverState.resources);
    if (Array.isArray(serverState.requests)) setRequests(serverState.requests);
    if (Array.isArray(serverState.posts)) setPosts(serverState.posts);
    if (Array.isArray(serverState.categories) && serverState.categories.length > 0) {
      setCategories(serverState.categories);
    }
    if (typeof serverState.announcement === 'string') setAnnouncement(serverState.announcement);
    if (Array.isArray(serverState.leaderboard)) setLeaderboard(serverState.leaderboard);
    if (Array.isArray(serverState.transactions)) setTransactions(serverState.transactions);
    if (Array.isArray(serverState.negotiations)) setNegotiations(serverState.negotiations);
    if (Array.isArray(serverState.paymentOrders)) setPaymentOrders(serverState.paymentOrders);
    if (Array.isArray(serverState.mediationCases)) setMediationCases(serverState.mediationCases);
    if (Array.isArray(serverState.notifications)) setNotifications(serverState.notifications);
    if (Array.isArray(serverState.messages)) setMessages(serverState.messages);
  }, []);

  const clearAuthLocal = useCallback(
    (expired = false) => {
      const wasSignedIn = Boolean(authTokenRef.current);
      authTokenRef.current = null;
      saveStoredAuthToken(null);
      setUser(null);
      setTransactions([]);
      setNegotiations([]);
      setPaymentOrders([]);
      setMediationCases([]);
      setNotifications([]);
      if (expired && wasSignedIn) {
        showToast('Your session expired after 30 minutes of inactivity. Please sign in to return to this page.', 'error');
      }
    },
    [showToast]
  );

  const apiFetchWithSessionGuard = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const res = await apiFetch(input, init);
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (
        res.status === 401 &&
        authTokenRef.current &&
        !urlStr.includes('/api/auth/login') &&
        !urlStr.includes('/api/auth/register') &&
        !urlStr.includes('/api/auth/reset-password') &&
        !urlStr.includes('/api/auth/session')
      ) {
        clearAuthLocal(true);
      }
      return res;
    },
    [apiFetch, clearAuthLocal]
  );

  const refreshState = useCallback(async () => {
    try {
      const res = await apiFetch('/api/campus-state');
      if (res.status === 401) {
        clearAuthLocal(true);
        return;
      }
      const data = await readJsonSafe<{ ok?: boolean; state?: ScopedServerState }>(res);
      if (res.ok && data?.ok && data?.state) {
        applyServerState(data.state);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [apiFetch, applyServerState, clearAuthLocal]);

  // Tab reload session restoration (sessionStorage only; fresh visits/tabs show Sign In without auto-login)
  useEffect(() => {
    let active = true;
    const initSession = async () => {
      try {
        const healthPromise = fetch('/api/health')
          .then((res) => readJsonSafe<{ ok?: boolean; storage?: 'connected' | 'not connected' }>(res))
          .then((hData) => {
            if (active && (hData?.storage === 'connected' || hData?.storage === 'not connected')) {
              setStorageStatus(hData.storage);
            }
          })
          .catch(() => {});

        const storedToken = loadStoredAuthToken();
        if (!storedToken) {
          authTokenRef.current = null;
          setUser(null);
          try {
            const res = await fetch('/api/public-metrics');
            const mData = await readJsonSafe<{
              ok?: boolean;
              storage?: 'connected' | 'not connected';
              metrics?: PublicMetrics;
            }>(res);
            if (active && mData?.ok) {
              if (mData.metrics) setPublicMetrics(mData.metrics);
              if (mData.storage === 'connected' || mData.storage === 'not connected') {
                setStorageStatus(mData.storage);
              }
            }
          } catch {
            // Ignore public metrics network error
          }
          await healthPromise;
          return;
        }

        authTokenRef.current = storedToken;
        const { res: sessRes, data } = await fetchJsonWithRetry<{
          ok?: boolean;
          metrics?: PublicMetrics;
          authenticated?: boolean;
          user?: StudentUser | null;
          token?: string | null;
          state?: ScopedServerState;
        }>('/api/auth/session', {}, 2);
        await healthPromise;
        if (!active) return;
        if (data?.metrics) setPublicMetrics(data.metrics);
        if (data?.authenticated && data?.user) {
          if (data.token) {
            authTokenRef.current = data.token;
            saveStoredAuthToken(data.token);
          }
          setUser(data.user);
          if (data.state) applyServerState(data.state);
        } else if (sessRes?.ok && data?.ok && !data.authenticated) {
          clearAuthLocal(true);
        }
      } catch {
        // Ignore network error on initial load
      } finally {
        if (active) setSessionChecked(true);
      }
    };

    initSession();
    return () => {
      active = false;
    };
  }, [fetchJsonWithRetry, applyServerState, clearAuthLocal]);

  // Exact live metrics & catalog visibility:
  // - Heartbeat every 30s (marks user online within 90s window)
  // - HTTP polling every 10s (metrics + all new/updated listings across signed-in users; no WebSockets on Vercel)
  useEffect(() => {
    if (!user) {
      const pollPublicMetrics = async () => {
        try {
          const res = await fetch('/api/public-metrics');
          const data = await readJsonSafe<{
            ok?: boolean;
            storage?: 'connected' | 'not connected';
            metrics?: PublicMetrics;
          }>(res);
          if (data?.ok) {
            if (data.metrics) setPublicMetrics(data.metrics);
            if (data.storage === 'connected' || data.storage === 'not connected') {
              setStorageStatus(data.storage);
            }
          }
        } catch {
          // Ignore transient network errors
        }
      };
      const publicTimer = window.setInterval(() => {
        void pollPublicMetrics();
      }, 10000);
      return () => window.clearInterval(publicTimer);
    }

    const sendHeartbeat = async () => {
      try {
        const res = await apiFetch('/api/auth/heartbeat', { method: 'POST' });
        if (res.status === 401) {
          clearAuthLocal(true);
          return;
        }
        const data = await readJsonSafe<{ metrics?: PublicMetrics }>(res);
        if (data?.metrics) setPublicMetrics(data.metrics);
      } catch {
        // Ignore transient network errors
      }
    };

    void sendHeartbeat();

    const heartbeatTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void sendHeartbeat();
      }
    }, 30000);

    const statePollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshState();
      }
    }, 10000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void sendHeartbeat();
        void refreshState();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(heartbeatTimer);
      window.clearInterval(statePollTimer);
    };
  }, [user, apiFetch, clearAuthLocal, refreshState]);

  const requirePsgUser = () => {
    if (!user || !isPsgCollegeEmail(user.email)) {
      setAuthModalOpen(true);
      showToast(
        `Only verified ${COLLEGE_INFO.shortName} (${COLLEGE_INFO.allowedEmailDomain}) users can perform this action.`,
        'error'
      );
      return false;
    }
    return true;
  };

  const requireMainCreator = () => {
    if (!isMainCreatorEmail(user?.email)) {
      showToast(
        `Access restricted: Only Main Creator ${MAIN_CREATOR.name} (${MAIN_CREATOR.email}) can modify the website.`,
        'error'
      );
      return false;
    }
    return true;
  };

  const recordSearchLog = (query: string, department = 'All', category = 'All') => {
    if (!user) return;
    const trimmed = query.trim();
    if (!trimmed && department === 'All' && category === 'All') return;
    void apiFetch('/api/search-logs', {
      method: 'POST',
      body: JSON.stringify({ query: trimmed, department, category }),
    }).catch(() => {});
  };

  // Automatic Cross-Department Matching Engine
  const crossDepartmentMatches = useMemo<CrossDeptMatch[]>(() => {
    const matches: CrossDeptMatch[] = [];
    requests.forEach((req) => {
      const keywords = req.title
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 3);
      resources.forEach((res) => {
        if (res.status !== 'Available') return;
        const haystack = `${res.name} ${res.description} ${res.category} ${(res.tags || []).join(' ')}`.toLowerCase();
        const hit = keywords.some((kw) => haystack.includes(kw)) || res.category === req.category;
        if (hit && res.department !== req.department) {
          matches.push({
            id: `match-${req.id}-${res.id}`,
            request: req,
            resource: res,
            summary: `${req.department} student needs "${req.title}" — ${res.department} contributor has "${res.name}"`,
          });
        }
      });
    });
    return matches.slice(0, 6);
  }, [requests, resources]);

  const recommendedForMyDept = useMemo(() => {
    const myDept = user?.department || 'RAI';
    return resources.filter((r) => r.status === 'Available' && r.department === myDept).slice(0, 4);
  }, [resources, user]);

  const recommendedAcrossCampus = useMemo(() => {
    const myDept = user?.department || 'RAI';
    return resources
      .filter((r) => r.status === 'Available' && r.department !== myDept)
      .sort((a, b) => b.views - a.views)
      .slice(0, 4);
  }, [resources, user]);

  const departmentStats = useMemo(() => {
    return DEPARTMENTS.map((d) => ({
      ...d,
      count: resources.filter((r) => r.department === d.code).length,
      donatedCount: resources.filter((r) => r.department === d.code && r.action === 'Donate').length,
    }));
  }, [resources]);

  const toggleWishlist = (id: string) => {
    if (!requirePsgUser()) return;
    setWishlist((prev) => {
      const exists = prev.includes(id);
      showToast(exists ? 'Removed from Wishlist' : 'Saved to Wishlist');
      return exists ? prev.filter((item) => item !== id) : [id, ...prev];
    });
  };

  const trackView = (id: string) => {
    setRecentlyViewed((prev) => [id, ...prev.filter((x) => x !== id)].slice(0, 8));
    if (user) {
      void apiFetch(`/api/resources/${encodeURIComponent(id)}/view`, { method: 'POST' }).catch(() => {});
    }
  };

  // --- Resource CRUD (No arbitrary min/max price caps) ---
  const addOrUpdateResource = async (form: AddResourceInput): Promise<boolean> => {
    if (!requirePsgUser() || !user) return false;
    const originalPrice = Number(form.originalPrice);
    if (!Number.isFinite(originalPrice) || originalPrice < 0) {
      showToast('Original retail MRP must be a valid non-negative number.', 'error');
      return false;
    }

    const expectedPrice = form.action === 'Sell' || form.action === 'Rent' ? Number(form.price) : 0;
    if ((form.action === 'Sell' || form.action === 'Rent') && (!Number.isFinite(expectedPrice) || expectedPrice <= 0)) {
      showToast('Please enter a valid positive price in ₹.', 'error');
      return false;
    }

    const sellerPhone = (form.sellerPhone ?? user.phone ?? '').trim();
    const sellerWhatsapp = (form.sellerWhatsapp ?? user.whatsapp ?? sellerPhone).trim();
    if (!sellerPhone || !sellerWhatsapp) {
      showToast('Please enter both your Phone Number and WhatsApp Number so buyers can contact you.', 'error');
      return false;
    }

    try {
      const url = form.id ? `/api/resources/${encodeURIComponent(form.id)}` : '/api/resources';
      const method = form.id ? 'PATCH' : 'POST';
      const res = await apiFetch(url, {
        method,
        body: JSON.stringify({
          ...form,
          originalPrice,
          price: expectedPrice,
          sellerPhone,
          sellerWhatsapp,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not save listing.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      if (sellerPhone !== user.phone || sellerWhatsapp !== user.whatsapp) {
        setUser((u) => (u ? { ...u, phone: sellerPhone, whatsapp: sellerWhatsapp } : u));
      }
      if (!form.id) {
        const pts = form.action === 'Donate' ? 100 : 50;
        setUser((u) => (u ? { ...u, greenPoints: u.greenPoints + pts } : u));
        showToast(`Resource published across all 10 departments! Earned +${pts} Green Points.`);
      } else {
        showToast('Listing updated successfully.');
      }
      return true;
    } catch {
      showToast('Network error saving listing. Please try again.', 'error');
      return false;
    }
  };

  const updateResourceStatus = async (id: string, status: ResourceStatus) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/resources/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Failed to update listing status.', 'error');
        return;
      }
      if (data.state) applyServerState(data.state);
      showToast(`Listing marked as ${status}.`);
    } catch {
      showToast('Failed to update listing status.', 'error');
    }
  };

  const deleteResource = async (id: string) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/resources/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Failed to remove listing.', 'error');
        return;
      }
      if (data.state) applyServerState(data.state);
      showToast('Listing removed.');
    } catch {
      showToast('Failed to remove listing.', 'error');
    }
  };

  // --- Donate / Borrow / Exchange Requests ---
  const createTransaction = async (
    resource: ResourceItem,
    type: 'Donate' | 'Borrow' | 'Exchange',
    extra?: {
      note?: string;
      counterOffer?: string;
      returnDate?: string;
      buyerPhone?: string;
      buyerWhatsapp?: string;
    }
  ): Promise<boolean> => {
    if (!requirePsgUser() || !user) return false;
    const buyerPhone = (extra?.buyerPhone ?? user.phone ?? '').trim();
    const buyerWhatsapp = (extra?.buyerWhatsapp ?? user.whatsapp ?? buyerPhone).trim();
    if (!buyerPhone || !buyerWhatsapp) {
      showToast('Please provide your Phone Number and WhatsApp Number so the seller can contact you.', 'error');
      return false;
    }

    try {
      const res = await apiFetch('/api/transactions/request', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: resource.id,
          type,
          note: extra?.note,
          counterOffer: extra?.counterOffer,
          returnDate: extra?.returnDate,
          buyerPhone,
          buyerWhatsapp,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || `Unable to submit ${type} request.`, 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      setUser((u) => (u ? { ...u, greenPoints: u.greenPoints + 25, phone: buyerPhone, whatsapp: buyerWhatsapp } : u));
      showToast(`${type} request confirmed (+25 Green Points).`);
      return true;
    } catch {
      showToast(`Network error creating ${type} request.`, 'error');
      return false;
    }
  };

  const updateTransactionStatus = async (txId: string, status: string, borrowStatus?: BorrowLifecycleStatus) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, borrowStatus }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update transaction status.', 'error');
        return;
      }
      if (data.state) applyServerState(data.state);
      showToast(`Updated status to: ${status}`);
    } catch {
      showToast('Could not update transaction status.', 'error');
    }
  };

  const updateTransactionReturnCheck = async (
    txId: string,
    updates: {
      handoverPhoto?: string;
      returnPhoto?: string;
      aiReturnCheck?: AiReturnCheckResult;
    }
  ) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/return-check`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
      }
    } catch {
      showToast('Could not save return check photo.', 'error');
    }
  };

  const chargeDamageFine = async (txId: string, fineAmount: number, damageNote: string): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/damage-fine`, {
        method: 'POST',
        body: JSON.stringify({ fineAmount, damageNote }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not charge damage fine.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast(`Damage fine of ₹${Math.round(fineAmount)} charged — buyer must settle with the owner.`);
      return true;
    } catch {
      showToast('Network error charging damage fine.', 'error');
      return false;
    }
  };

  const confirmHandover = async (txId: string): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/confirm-handover`, {
        method: 'POST',
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not confirm handover.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Handover confirmed!');
      return true;
    } catch {
      showToast('Network error confirming handover.', 'error');
      return false;
    }
  };

  const rejectHandover = async (txId: string): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/reject-handover`, {
        method: 'POST',
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not reject handover.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Reservation cancelled — item is Available again.');
      return true;
    } catch {
      showToast('Network error rejecting handover.', 'error');
      return false;
    }
  };

  const confirmReturn = async (txId: string): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/transactions/${encodeURIComponent(txId)}/confirm-return`, {
        method: 'POST',
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not confirm return.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Return confirmed — item is Available again.');
      return true;
    } catch {
      showToast('Network error confirming return.', 'error');
      return false;
    }
  };

  // --- Campus Handover & Mutual Deal Orders ---
  const createPaymentOrder = async (payload: CreatePaymentOrderPayload): Promise<CreatePaymentOrderResult> => {
    if (!requirePsgUser()) {
      return { ok: false, error: 'Please sign in with @psgitech.ac.in to continue.' };
    }
    const { res, data, networkError } = await fetchJsonWithRetry<CreatePaymentOrderResult & { state?: ScopedServerState }>(
      '/api/payments/create-order',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      1
    );
    if (data?.state) applyServerState(data.state);
    if (!res || !data) {
      return { ok: false, error: networkError || 'Could not reach server. Please retry.' };
    }
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || 'Unable to confirm campus handover order.',
      };
    }
    if (data.order?.status === 'Campus Handover') {
      showToast(
        payload.actionType === 'Fine'
          ? `Damage fine settled via ${payload.paymentMethod}!`
          : `Reserved / Pending handover with seller (${payload.paymentMethod})!`
      );
    }
    return data;
  };

  const cancelPaymentOrder = async (orderId: string) => {
    try {
      await apiFetch(`/api/payments/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
      await refreshState();
    } catch {
      // Ignore
    }
  };

  const openQuickCheckout = (
    item: ResourceItem,
    options?: {
      negotiationId?: string;
      amountInr?: number;
      rentalDays?: number;
      rentWeeks?: number;
      rentReturnDate?: string;
      rentMutualNote?: string;
      paymentMethod?: PaymentMethod;
      buyerPhone?: string;
      buyerWhatsapp?: string;
    }
  ) => {
    if (!requirePsgUser() || !user) return;
    if (
      item.sellerId === user.id ||
      (item.sellerEmail && item.sellerEmail.toLowerCase() === user.email.toLowerCase())
    ) {
      showToast('This is your own listing.', 'error');
      return;
    }
    if (item.status === 'Reserved') {
      showToast('This resource is Reserved / Pending handover with another buyer.', 'error');
      return;
    }
    if (item.status === 'Rented') {
      showToast('This resource is currently Rented out.', 'error');
      return;
    }
    if (item.status === 'Sold' || item.status === 'Paused' || item.quantity <= 0) {
      showToast(item.status === 'Paused' ? 'This listing is currently paused.' : 'This resource is already Sold Out.', 'error');
      return;
    }

    const acceptedNeg = options?.negotiationId
      ? negotiations.find((n) => n.id === options.negotiationId)
      : negotiations.find(
          (n) =>
            n.resourceId === item.id &&
            n.status === 'Accepted' &&
            Boolean(n.agreedPrice) &&
            !n.purchasedTxId &&
            (n.buyerId === user.id || n.buyerEmail?.toLowerCase() === user.email.toLowerCase())
        );

    const rentalDays = Math.max(
      1,
      Math.min(365, Math.floor(options?.rentalDays || (options?.rentWeeks ? options.rentWeeks * 7 : 7)))
    );
    const rentWeeks = Math.max(1, Math.round((rentalDays / 7) * 10) / 10);
    const calcRentalTotal = (unitPrice: number) => {
      const perDay = item.rentPeriodUnit === 'month' ? unitPrice / 30 : unitPrice / 7;
      return Math.max(1, Math.round(perDay * rentalDays));
    };
    const listedTotal = item.action === 'Rent' ? calcRentalTotal(item.price) : item.price;
    const finalAmount =
      options?.amountInr ??
      (acceptedNeg?.agreedPrice
        ? item.action === 'Rent'
          ? calcRentalTotal(acceptedNeg.agreedPrice)
          : acceptedNeg.agreedPrice
        : listedTotal);

    setQuickCheckoutRequest({
      actionType: item.action === 'Rent' ? 'Rent' : 'Purchase',
      resourceId: item.id,
      resourceName: item.name,
      sellerName: item.sellerName,
      sellerEmail: item.sellerEmail,
      sellerDepartment: item.department,
      listedPriceInr: listedTotal,
      amountInr: finalAmount,
      paymentMethod:
        options?.paymentMethod ||
        (item.action === 'Rent' ? 'Mutual Deal (Settle with Owner)' : 'Cash on Campus Handover'),
      negotiationId: acceptedNeg?.id || options?.negotiationId,
      rentalDays: item.action === 'Rent' ? rentalDays : undefined,
      rentWeeks: item.action === 'Rent' ? rentWeeks : undefined,
      rentReturnDate: options?.rentReturnDate,
      rentMutualNote: options?.rentMutualNote,
      buyerPhone: options?.buyerPhone ?? user.phone ?? '',
      buyerWhatsapp: options?.buyerWhatsapp ?? user.whatsapp ?? user.phone ?? '',
    });
  };

  const closeQuickCheckout = () => setQuickCheckoutRequest(null);

  // --- Buyer-Seller Negotiations ---
  const submitNegotiation = async (
    resource: ResourceItem,
    offeredPrice: number,
    message: string,
    buyerPhoneInput?: string,
    buyerWhatsappInput?: string
  ): Promise<boolean> => {
    if (!requirePsgUser() || !user) return false;
    const priceNum = Number(offeredPrice);
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      showToast('Please enter a valid positive negotiation price in ₹.', 'error');
      return false;
    }
    const buyerPhone = (buyerPhoneInput ?? user.phone ?? '').trim();
    const buyerWhatsapp = (buyerWhatsappInput ?? user.whatsapp ?? buyerPhone).trim();
    if (!buyerPhone || !buyerWhatsapp) {
      showToast('Please enter your Phone & WhatsApp number so the seller can contact you back.', 'error');
      return false;
    }

    try {
      const res = await apiFetch('/api/negotiations', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: resource.id,
          offeredPrice: priceNum,
          message,
          buyerPhone,
          buyerWhatsapp,
        }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not submit negotiation offer.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast(`Negotiation offer of ₹${Math.round(priceNum)} sent to ${resource.sellerName}!`);
      return true;
    } catch {
      showToast('Network error submitting negotiation.', 'error');
      return false;
    }
  };

  const respondNegotiation = async (
    negId: string,
    status: NegotiationOffer['status'],
    counterPrice?: number,
    message?: string
  ): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/negotiations/${encodeURIComponent(negId)}/respond`, {
        method: 'POST',
        body: JSON.stringify({ status, counterPrice, message }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not respond to negotiation.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast(
        status === 'Countered' && counterPrice
          ? `Counter-offer of ₹${Math.round(counterPrice)} sent.`
          : `Negotiation marked ${status}.`
      );
      return true;
    } catch {
      showToast('Network error updating negotiation.', 'error');
      return false;
    }
  };

  // --- Mediation Hub ---
  const initiateMediation = async (transactionId: string): Promise<MediationCase | null> => {
    if (!requirePsgUser()) return null;
    try {
      const res = await apiFetch('/api/mediations/initiate', {
        method: 'POST',
        body: JSON.stringify({ transactionId }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        error?: string;
        mediationCase?: MediationCase;
        state?: ScopedServerState;
      }>(res);
      if (!res.ok || !data?.ok || !data?.mediationCase) {
        showToast(data?.error || 'Unable to open Mediation Hub.', 'error');
        return null;
      }
      if (data.state) applyServerState(data.state);
      return data.mediationCase;
    } catch {
      showToast('Network error opening Mediation Hub.', 'error');
      return null;
    }
  };

  const sendMediationMessage = async (
    caseId: string,
    text: string,
    suggestedFineAmount?: number
  ): Promise<boolean> => {
    if (!requirePsgUser() || !text.trim()) return false;
    try {
      const res = await apiFetch(`/api/mediations/${encodeURIComponent(caseId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ text, suggestedFineAmount }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not send mediation message.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      return true;
    } catch {
      showToast('Network error sending mediation message.', 'error');
      return false;
    }
  };

  const acceptMediationFine = async (caseId: string, amount?: number): Promise<boolean> => {
    if (!requirePsgUser()) return false;
    try {
      const res = await apiFetch(`/api/mediations/${encodeURIComponent(caseId)}/accept-fine`, {
        method: 'POST',
        body: JSON.stringify({ amount }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not finalize mutual settlement.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Mutual settlement agreed in Mediation Hub!');
      return true;
    } catch {
      showToast('Network error finalizing settlement.', 'error');
      return false;
    }
  };

  // --- Reviews, Requests, Community, Messages, Admin ---
  const addReview = async (resourceId: string, rating: number, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    try {
      const res = await apiFetch(`/api/resources/${encodeURIComponent(resourceId)}/reviews`, {
        method: 'POST',
        body: JSON.stringify({ rating, text }),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast('Rating & review added!');
      }
    } catch {
      showToast('Could not submit review.', 'error');
    }
  };

  const addRequest = async (reqForm: Omit<ResourceRequest, 'id' | 'requesterName' | 'createdAt' | 'responses'>) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch('/api/requests', {
        method: 'POST',
        body: JSON.stringify(reqForm),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not post request.', 'error');
        return;
      }
      if (data.state) applyServerState(data.state);
      showToast('Requirement posted on Need It? Board.');
    } catch {
      showToast('Could not post request.', 'error');
    }
  };

  const respondToRequest = async (reqId: string) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/requests/${encodeURIComponent(reqId)}/respond`, { method: 'POST' });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast('Response sent to PSG iTech requester.');
      }
    } catch {
      // Ignore
    }
  };

  const addPost = async (postForm: { title: string; body: string; channel: string; type: string }) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch('/api/posts', {
        method: 'POST',
        body: JSON.stringify(postForm),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast('Published to PSG iTech Community.');
      }
    } catch {
      showToast('Could not publish post.', 'error');
    }
  };

  const likePost = async (postId: string) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch(`/api/posts/${encodeURIComponent(postId)}/like`, { method: 'POST' });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) applyServerState(data.state);
    } catch {
      // Ignore
    }
  };

  const addComment = async (postId: string, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    try {
      const res = await apiFetch(`/api/posts/${encodeURIComponent(postId)}/comment`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) applyServerState(data.state);
    } catch {
      // Ignore
    }
  };

  const sendMessage = async (withName: string, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    try {
      const res = await apiFetch('/api/messages', {
        method: 'POST',
        body: JSON.stringify({ withName, text }),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast(`Message sent to ${withName}`);
      }
    } catch {
      showToast('Could not send message.', 'error');
    }
  };

  const blockUser = (name: string) => {
    setBlockedUsers((prev) => (prev.includes(name) ? prev : [...prev, name]));
    showToast(`Muted / blocked ${name} locally.`);
  };

  const addReport = async (target: string, reason: string) => {
    if (!requirePsgUser()) return;
    try {
      const res = await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({ target, reason }),
      });
      if (res.ok) {
        showToast(`Report logged for Main Creator (${MAIN_CREATOR.name}) review.`);
      }
    } catch {
      showToast('Could not log report.', 'error');
    }
  };

  const resolveReport = async (id: string) => {
    if (!requireMainCreator()) return;
    try {
      const res = await apiFetch(`/api/reports/${encodeURIComponent(id)}/resolve`, { method: 'POST' });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (res.ok && data?.ok) {
        if (data.state) applyServerState(data.state);
        showToast('Report marked resolved.');
      } else {
        showToast(data?.error || 'Could not resolve report.', 'error');
      }
    } catch {
      showToast('Could not resolve report.', 'error');
    }
  };

  const addCategory = async (name: string) => {
    if (!requireMainCreator()) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      const res = await apiFetch('/api/categories', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      const data = await readJsonSafe<{ error?: string; state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast(`Added category "${trimmed}".`);
      } else {
        showToast(data?.error || 'Could not add category.', 'error');
      }
    } catch {
      showToast('Could not add category.', 'error');
    }
  };

  const deleteCategory = async (name: string) => {
    if (!requireMainCreator()) return;
    try {
      const res = await apiFetch(`/api/categories/${encodeURIComponent(name)}`, { method: 'DELETE' });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (res.ok && data?.ok) {
        if (data.state) applyServerState(data.state);
        showToast(`Removed category "${name}".`);
      } else {
        showToast(data?.error || 'Could not delete category.', 'error');
      }
    } catch {
      showToast('Could not delete category.', 'error');
    }
  };

  const editPost = async (
    postId: string,
    updates: { title: string; body: string; channel?: string }
  ): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/posts/${encodeURIComponent(postId)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update post.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Post updated by Main Creator.');
      return true;
    } catch {
      showToast('Could not update post.', 'error');
      return false;
    }
  };

  const deletePost = async (postId: string): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/posts/${encodeURIComponent(postId)}`, { method: 'DELETE' });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not delete post.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Post deleted by Main Creator.');
      return true;
    } catch {
      showToast('Could not delete post.', 'error');
      return false;
    }
  };

  const deleteComment = async (postId: string, commentId: string): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(
        `/api/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
        { method: 'DELETE' }
      );
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not delete comment.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Comment removed by Main Creator.');
      return true;
    } catch {
      showToast('Could not delete comment.', 'error');
      return false;
    }
  };

  const toggleBanUser = async (email: string, banned: boolean, banReason?: string): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(email)}/ban`, {
        method: 'POST',
        body: JSON.stringify({ banned, banReason }),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update ban status.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast(banned ? `Suspended account ${email}.` : `Restored account ${email}.`);
      return true;
    } catch {
      showToast('Could not update ban status.', 'error');
      return false;
    }
  };

  const deleteUserAccount = async (email: string): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/admin/users/${encodeURIComponent(email)}`, { method: 'DELETE' });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not delete user account.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast(`Deleted user account ${email}.`);
      return true;
    } catch {
      showToast('Could not delete user account.', 'error');
      return false;
    }
  };

  const adminUpdateTransaction = async (
    txId: string,
    updates: {
      status?: string;
      borrowStatus?: BorrowLifecycleStatus;
      damageFineStatus?: CampusTransaction['damageFineStatus'];
      note?: string;
    }
  ): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/admin/transactions/${encodeURIComponent(txId)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update transaction.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Transaction updated by Main Creator.');
      return true;
    } catch {
      showToast('Could not update transaction.', 'error');
      return false;
    }
  };

  const adminUpdateMediation = async (
    caseId: string,
    updates: { status?: MediationCase['status']; agreedFineAmount?: number; note?: string }
  ): Promise<boolean> => {
    if (!requireMainCreator()) return false;
    try {
      const res = await apiFetch(`/api/admin/mediations/${encodeURIComponent(caseId)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      const data = await readJsonSafe<{ ok?: boolean; error?: string; state?: ScopedServerState }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update mediation case.', 'error');
        return false;
      }
      if (data.state) applyServerState(data.state);
      showToast('Mediation case updated by Main Creator.');
      return true;
    } catch {
      showToast('Could not update mediation case.', 'error');
      return false;
    }
  };

  const updateAccountDetails = async (
    targetEmail: string,
    updates: Partial<{
      name: string;
      regNo: string;
      department: DepartmentCode;
      academicYear: AcademicYear;
      semester: string;
      phone: string;
      whatsapp: string;
      greenPoints: number;
      verified: boolean;
      password: string;
      bio: string;
    }>
  ): Promise<boolean> => {
    if (!requirePsgUser() || !user) return false;
    const cleanEmail = targetEmail.trim().toLowerCase();
    const isSelf = user.email.toLowerCase() === cleanEmail;
    if (!isMainCreator && !isSelf) {
      showToast(`Only Main Creator (${MAIN_CREATOR.name}) can modify other accounts.`, 'error');
      return false;
    }
    if (updates.password && updates.password.trim().length > 0 && updates.password.trim().length < 6) {
      showToast('New password must be at least 6 characters long.', 'error');
      return false;
    }

    try {
      const res = await apiFetch('/api/auth/update-account', {
        method: 'POST',
        body: JSON.stringify({ targetEmail: cleanEmail, updates }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        error?: string;
        updatedUser?: StudentUser;
        state?: ScopedServerState;
      }>(res);
      if (!res.ok || !data?.ok) {
        showToast(data?.error || 'Could not update account details.', 'error');
        return false;
      }
      if (data.updatedUser && isSelf) {
        setUser(data.updatedUser);
      }
      if (data.state) applyServerState(data.state);
      showToast(`Account details updated for ${cleanEmail}.`);
      return true;
    } catch {
      showToast('Network error updating account.', 'error');
      return false;
    }
  };

  const updateAnnouncement = async (text: string) => {
    if (!requireMainCreator()) return;
    try {
      const res = await apiFetch('/api/announcement', {
        method: 'POST',
        body: JSON.stringify({ text }),
      });
      const data = await readJsonSafe<{ state?: ScopedServerState }>(res);
      if (res.ok && data?.state) {
        applyServerState(data.state);
        showToast('Top announcement updated by Main Creator.');
      }
    } catch {
      showToast('Could not update announcement.', 'error');
    }
  };

  const markNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
    if (user) {
      void apiFetch('/api/notifications/read', { method: 'POST' }).catch(() => {});
    }
  };

  // --- Auth Flows (Resilient fetch + no insecure local fallbacks) ---
  const registerAccount = async (
    form: RegisterInput
  ): Promise<{ ok: boolean; error?: string; alreadyExists?: boolean }> => {
    if (!isPsgCollegeEmail(form.email)) {
      return {
        ok: false,
        error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
      };
    }
    const cleanEmail = form.email.trim().toLowerCase();
    if (form.password.length < 6) {
      return { ok: false, error: 'Password must be at least 6 characters long.' };
    }

    const { res, data, networkError } = await fetchJsonWithRetry<{
      ok?: boolean;
      error?: string;
      alreadyExists?: boolean;
      token?: string;
      user?: StudentUser;
      state?: ScopedServerState;
    }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(form),
    });

    if (!res || !data) {
      return { ok: false, error: networkError || 'Unable to reach server during registration. Please retry.' };
    }
    if (!res.ok || !data.ok || !data.user) {
      return {
        ok: false,
        alreadyExists: Boolean(data.alreadyExists || res.status === 409),
        error: data.error || 'Could not register account.',
      };
    }
    if (data.token) {
      authTokenRef.current = data.token;
      saveStoredAuthToken(data.token);
    }
    if (data.state) applyServerState(data.state);
    const sessionUser: StudentUser = data.user;
    setUser(sessionUser);
    setAuthModalOpen(false);
    const mainCreator = isMainCreatorEmail(cleanEmail);
    showToast(
      mainCreator
        ? `Welcome Main Creator ${sessionUser.name}! Account created and full access unlocked.`
        : `Account created! Welcome to RE:SOURCE PSG iTech, ${sessionUser.name}.`
    );
    return { ok: true };
  };

  const loginWithPassword = async (
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string; notRegistered?: boolean }> => {
    if (!isPsgCollegeEmail(email)) {
      return {
        ok: false,
        error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
      };
    }
    const cleanEmail = email.trim().toLowerCase();

    const { res, data, networkError } = await fetchJsonWithRetry<{
      ok?: boolean;
      error?: string;
      notRegistered?: boolean;
      token?: string;
      user?: StudentUser;
      state?: ScopedServerState;
    }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail, password }),
    });

    if (!res || !data) {
      return { ok: false, error: networkError || 'Unable to reach server during sign-in. Please retry.' };
    }
    if (!res.ok || !data.ok || !data.user) {
      return {
        ok: false,
        notRegistered: Boolean(data.notRegistered),
        error: data.error || 'Sign in failed.',
      };
    }
    if (data.token) {
      authTokenRef.current = data.token;
      saveStoredAuthToken(data.token);
    }
    if (data.state) applyServerState(data.state);
    const sessionUser: StudentUser = data.user;
    setUser(sessionUser);
    setAuthModalOpen(false);
    showToast(`Signed in as ${sessionUser.name} (${sessionUser.email}).`);
    return { ok: true };
  };

  const requestPasswordReset = async (
    email: string
  ): Promise<{ ok: boolean; message?: string; error?: string }> => {
    if (!isPsgCollegeEmail(email)) {
      return {
        ok: false,
        error: `Please enter a valid ${COLLEGE_INFO.allowedEmailDomain} email address.`,
      };
    }
    const cleanEmail = email.trim().toLowerCase();
    const { res, data, networkError } = await fetchJsonWithRetry<{
      ok?: boolean;
      message?: string;
      error?: string;
    }>('/api/auth/request-reset', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail }),
    });
    if (!res || !data) {
      return { ok: false, error: networkError || 'Unable to reach server for password reset.' };
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Could not issue reset code.' };
    }
    showToast(data.message || `Password reset request submitted for ${cleanEmail}.`);
    return { ok: true, message: data.message };
  };

  const resetPasswordWithCode = async (
    email: string,
    code: string,
    newPassword: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (newPassword.length < 6) {
      return { ok: false, error: 'New password must be at least 6 characters long.' };
    }
    const cleanEmail = email.trim().toLowerCase();
    const { res, data, networkError } = await fetchJsonWithRetry<{
      ok?: boolean;
      error?: string;
    }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email: cleanEmail, code: code.trim(), newPassword }),
    });
    if (!res || !data) {
      return { ok: false, error: networkError || 'Unable to reach server to update password.' };
    }
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.error || 'Could not reset password.' };
    }
    showToast('Password updated successfully! You can now sign in with your new password.');
    return { ok: true };
  };

  const logoutUser = async () => {
    try {
      const res = await apiFetch('/api/auth/logout', { method: 'POST' });
      const data = await readJsonSafe<{ metrics?: PublicMetrics }>(res);
      if (data?.metrics) setPublicMetrics(data.metrics);
    } catch {
      // Ignore network error
    }
    clearAuthLocal();
    showToast('Signed out. Log in with a @psgitech.ac.in email to continue.');
  };

  return (
    <AppContext.Provider
      value={{
        user,
        sessionChecked,
        setUser,
        apiFetch: apiFetchWithSessionGuard,
        refreshState,
        isCreator,
        isMainCreator,
        publicMetrics,
        leaderboard,
        resources,
        requests,
        posts,
        categories,
        wishlist,
        recentlyViewed,
        transactions,
        negotiations,
        paymentOrders,
        mediationCases,
        messages,
        notifications,
        blockedUsers,
        announcement,
        updateAnnouncement,
        crossDepartmentMatches,
        departmentStats,
        recommendedForMyDept,
        recommendedAcrossCampus,
        toast,
        showToast,
        authModalOpen,
        setAuthModalOpen,
        toggleWishlist,
        trackView,
        recordSearchLog,
        addOrUpdateResource,
        updateResourceStatus,
        deleteResource,
        createTransaction,
        updateTransactionStatus,
        updateTransactionReturnCheck,
        chargeDamageFine,
        confirmHandover,
        rejectHandover,
        confirmReturn,
        createPaymentOrder,
        cancelPaymentOrder,
        quickCheckoutRequest,
        openQuickCheckout,
        closeQuickCheckout,
        submitNegotiation,
        respondNegotiation,
        initiateMediation,
        sendMediationMessage,
        acceptMediationFine,
        addReview,
        addRequest,
        respondToRequest,
        addPost,
        likePost,
        addComment,
        sendMessage,
        blockUser,
        addReport,
        resolveReport,
        addCategory,
        deleteCategory,
        editPost,
        deletePost,
        deleteComment,
        toggleBanUser,
        deleteUserAccount,
        adminUpdateTransaction,
        adminUpdateMediation,
        updateAccountDetails,
        markNotificationsRead,
        loggedInMembersCount: publicMetrics.onlineNowUsers ?? publicMetrics.activeLoggedInUsers,
        totalRegisteredUsers: publicMetrics.totalRegisteredUsers,
        storageStatus,
        registerAccount,
        loginWithPassword,
        requestPasswordReset,
        resetPasswordWithCode,
        logoutUser,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
