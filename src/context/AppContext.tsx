import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import {
  INITIAL_RESOURCES,
  INITIAL_REQUESTS,
  INITIAL_POSTS,
  DEPARTMENTS,
  CATEGORIES as INITIAL_CATEGORIES,
  ASSETS,
  PRICE_RULES,
  isPsgCollegeEmail,
  isCreatorEmail,
  isMainCreatorEmail,
  getCreatorByEmail,
  COLLEGE_INFO,
  MAIN_CREATOR,
} from '../data/mockData';
import type {
  StudentUser,
  RegisteredAccount,
  ResourceItem,
  ResourceRequest,
  CommunityPost,
  CampusTransaction,
  DirectMessage,
  AppNotification,
  ModerationReport,
  CrossDeptMatch,
  NegotiationOffer,
  VisitorLog,
  SearchLog,
  PaymentMethod,
  DepartmentCode,
  AcademicYear,
  ResourceAction,
  ResourceCondition,
  ResourceStatus,
  BorrowLifecycleStatus,
  AiReturnCheckResult,
} from '../types';

const STORAGE_KEY = 'resource_psgitech_v7';
const SESSION_STORAGE_KEY = 'resource_psgitech_session_v1';
const SESSION_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

interface SavedSession {
  user: StudentUser;
  lastActiveAt: number;
}

function loadValidSession(): StudentUser | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (!parsed?.user || !isPsgCollegeEmail(parsed.user.email || '')) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    const lastActive = typeof parsed.lastActiveAt === 'number' ? parsed.lastActiveAt : 0;
    if (Date.now() - lastActive >= SESSION_TIMEOUT_MS) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed.user;
  } catch {
    return null;
  }
}

function saveSession(student: StudentUser | null) {
  try {
    if (!student) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
      return;
    }
    const payload: SavedSession = { user: student, lastActiveAt: Date.now() };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
}

function touchSessionActivity() {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (!parsed?.user) return;
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ user: parsed.user, lastActiveAt: Date.now() })
    );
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

interface AppContextValue {
  user: StudentUser | null;
  setUser: React.Dispatch<React.SetStateAction<StudentUser | null>>;
  registeredAccounts: RegisteredAccount[];
  isCreator: boolean;
  isMainCreator: boolean;
  resources: ResourceItem[];
  requests: ResourceRequest[];
  posts: CommunityPost[];
  categories: string[];
  wishlist: string[];
  recentlyViewed: string[];
  transactions: CampusTransaction[];
  negotiations: NegotiationOffer[];
  visitLogs: VisitorLog[];
  searchLogs: SearchLog[];
  messages: DirectMessage[];
  notifications: AppNotification[];
  reports: ModerationReport[];
  blockedUsers: string[];
  announcement: string;
  updateAnnouncement: (text: string) => void;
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
  addOrUpdateResource: (form: AddResourceInput) => boolean;
  updateResourceStatus: (id: string, status: ResourceStatus) => void;
  deleteResource: (id: string) => void;
  createTransaction: (
    resource: ResourceItem,
    type: 'Purchase' | 'Rent' | 'Donate' | 'Borrow' | 'Exchange',
    extra?: {
      note?: string;
      counterOffer?: string;
      returnDate?: string;
      rentDuration?: string;
      totalAmount?: number;
      buyerPhone?: string;
      buyerWhatsapp?: string;
      paymentMethod?: PaymentMethod;
      paymentReference?: string;
    }
  ) => void;
  updateTransactionStatus: (txId: string, status: string, borrowStatus?: BorrowLifecycleStatus) => void;
  updateTransactionReturnCheck: (
    txId: string,
    updates: {
      handoverPhoto?: string;
      returnPhoto?: string;
      aiReturnCheck?: AiReturnCheckResult;
    }
  ) => void;
  chargeDamageFine: (txId: string, fineAmount: number, damageNote: string) => void;
  payDamageFine: (txId: string, paymentMethod: PaymentMethod) => void;
  submitNegotiation: (
    resource: ResourceItem,
    offeredPrice: number,
    message: string,
    buyerPhone?: string,
    buyerWhatsapp?: string
  ) => boolean;
  respondNegotiation: (negId: string, status: NegotiationOffer['status'], counterPrice?: number) => void;
  addReview: (resourceId: string, rating: number, text: string) => void;
  addRequest: (reqForm: Omit<ResourceRequest, 'id' | 'requesterName' | 'createdAt' | 'responses'>) => void;
  respondToRequest: (reqId: string) => void;
  addPost: (postForm: { title: string; body: string; channel: string; type: string }) => void;
  likePost: (postId: string) => void;
  addComment: (postId: string, text: string) => void;
  sendMessage: (withName: string, text: string) => void;
  blockUser: (name: string) => void;
  addReport: (target: string, reason: string) => void;
  resolveReport: (id: string) => void;
  addCategory: (name: string) => void;
  toggleVerifyAccount: (email: string) => void;
  updateAccountDetails: (
    targetEmail: string,
    updates: Partial<
      Pick<
        RegisteredAccount,
        | 'name'
        | 'regNo'
        | 'department'
        | 'academicYear'
        | 'semester'
        | 'phone'
        | 'whatsapp'
        | 'greenPoints'
        | 'verified'
        | 'password'
        | 'bio'
      >
    >
  ) => boolean;
  markNotificationsRead: () => void;
  loggedInMembersCount: number;
  registerAccount: (form: RegisterInput) => Promise<{ ok: boolean; error?: string }>;
  loginWithPassword: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  requestPasswordReset: (email: string) => Promise<{ ok: boolean; code?: string; error?: string }>;
  resetPasswordWithCode: (email: string, newPassword: string) => Promise<{ ok: boolean; error?: string }>;
  logoutUser: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const loadSaved = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const saved = loadSaved();

  // Keep user signed in across page reloads; require re-login if closed/inactive for 10+ minutes
  const [user, setUser] = useState<StudentUser | null>(() => loadValidSession());
  const [registeredAccounts, setRegisteredAccounts] = useState<RegisteredAccount[]>(
    saved?.registeredAccounts ?? []
  );
  const [resources, setResources] = useState<ResourceItem[]>(saved?.resources ?? INITIAL_RESOURCES);
  const [requests, setRequests] = useState<ResourceRequest[]>(saved?.requests ?? INITIAL_REQUESTS);
  const [posts, setPosts] = useState<CommunityPost[]>(saved?.posts ?? INITIAL_POSTS);
  const [categories, setCategories] = useState<string[]>(saved?.categories ?? INITIAL_CATEGORIES);
  const [wishlist, setWishlist] = useState<string[]>(saved?.wishlist ?? []);
  const [recentlyViewed, setRecentlyViewed] = useState<string[]>(saved?.recentlyViewed ?? []);
  const [blockedUsers, setBlockedUsers] = useState<string[]>(saved?.blockedUsers ?? []);

  // Real member-only logs & transactions (no fake/demo user records)
  const [visitLogs, setVisitLogs] = useState<VisitorLog[]>(saved?.visitLogs ?? []);
  const [searchLogs, setSearchLogs] = useState<SearchLog[]>(saved?.searchLogs ?? []);
  const [negotiations, setNegotiations] = useState<NegotiationOffer[]>(saved?.negotiations ?? []);
  const [transactions, setTransactions] = useState<CampusTransaction[]>(saved?.transactions ?? []);
  const [messages, setMessages] = useState<DirectMessage[]>(saved?.messages ?? []);
  const [notifications, setNotifications] = useState<AppNotification[]>(saved?.notifications ?? []);
  const [reports, setReports] = useState<ModerationReport[]>(saved?.reports ?? []);
  const [announcement, setAnnouncement] = useState<string>(
    saved?.announcement ??
      'Exclusively for PSG Institute of Technology and Applied Research (@psgitech.ac.in) · GPay, PhonePe, Paytm & UPI Accepted · Direct Phone & WhatsApp Contact.'
  );

  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error'; id: number } | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const isCreator = isCreatorEmail(user?.email);
  const isMainCreator = isMainCreatorEmail(user?.email);

  const bootstrappedRef = React.useRef(false);
  const skipNextPushRef = React.useRef(false);

  // Sync user session + 10-minute inactivity / closed-site timeout
  useEffect(() => {
    saveSession(user);
    if (!user) return;

    let lastTouch = Date.now();
    const recordActivity = () => {
      const now = Date.now();
      if (now - lastTouch >= 5000) {
        lastTouch = now;
        touchSessionActivity();
      }
    };

    const checkExpiry = () => {
      try {
        const raw = localStorage.getItem(SESSION_STORAGE_KEY);
        if (!raw) {
          setUser(null);
          return true;
        }
        const parsed = JSON.parse(raw) as Partial<SavedSession>;
        const lastActive = typeof parsed?.lastActiveAt === 'number' ? parsed.lastActiveAt : 0;
        if (Date.now() - lastActive >= SESSION_TIMEOUT_MS) {
          localStorage.removeItem(SESSION_STORAGE_KEY);
          setUser(null);
          showToast('Session expired after 10 minutes of inactivity. Please sign in again.', 'error');
          return true;
        }
      } catch {
        // Ignore parse errors
      }
      return false;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (!checkExpiry()) {
          touchSessionActivity();
        }
      } else {
        touchSessionActivity();
      }
    };

    const onBeforeUnload = () => {
      touchSessionActivity();
    };

    window.addEventListener('pointerdown', recordActivity, { passive: true });
    window.addEventListener('keydown', recordActivity, { passive: true });
    window.addEventListener('scroll', recordActivity, { passive: true });
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);

    const expiryInterval = window.setInterval(() => {
      checkExpiry();
    }, 15000);

    return () => {
      window.removeEventListener('pointerdown', recordActivity);
      window.removeEventListener('keydown', recordActivity);
      window.removeEventListener('scroll', recordActivity);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(expiryInterval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.email]);

  const applyServerState = (serverState: {
    registeredAccounts?: RegisteredAccount[];
    visitLogs?: VisitorLog[];
    resources?: ResourceItem[];
    requests?: ResourceRequest[];
    posts?: CommunityPost[];
    categories?: string[];
    transactions?: CampusTransaction[];
    negotiations?: NegotiationOffer[];
    searchLogs?: SearchLog[];
    messages?: DirectMessage[];
    notifications?: AppNotification[];
    reports?: ModerationReport[];
    announcement?: string;
  }) => {
    skipNextPushRef.current = true;
    if (Array.isArray(serverState.registeredAccounts)) {
      setRegisteredAccounts(serverState.registeredAccounts);
    }
    if (Array.isArray(serverState.visitLogs)) {
      setVisitLogs(serverState.visitLogs);
    }
    if (Array.isArray(serverState.resources)) {
      setResources(serverState.resources);
    }
    if (Array.isArray(serverState.requests)) {
      setRequests(serverState.requests);
    }
    if (Array.isArray(serverState.posts)) {
      setPosts(serverState.posts);
    }
    if (Array.isArray(serverState.categories) && serverState.categories.length > 0) {
      setCategories(serverState.categories);
    }
    if (Array.isArray(serverState.transactions)) {
      setTransactions(serverState.transactions);
    }
    if (Array.isArray(serverState.negotiations)) {
      setNegotiations(serverState.negotiations);
    }
    if (Array.isArray(serverState.searchLogs)) {
      setSearchLogs(serverState.searchLogs);
    }
    if (Array.isArray(serverState.messages)) {
      setMessages(serverState.messages);
    }
    if (Array.isArray(serverState.notifications)) {
      setNotifications(serverState.notifications);
    }
    if (Array.isArray(serverState.reports)) {
      setReports(serverState.reports);
    }
    if (typeof serverState.announcement === 'string') {
      setAnnouncement(serverState.announcement);
    }
  };

  // Initial merge/bootstrap with shared backend + periodic live sync across browsers/devices
  useEffect(() => {
    let active = true;

    const bootstrap = async () => {
      try {
        const res = await fetch('/api/campus-state/bootstrap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            registeredAccounts: saved?.registeredAccounts ?? [],
            visitLogs: saved?.visitLogs ?? [],
            resources: saved?.resources ?? [],
            requests: saved?.requests ?? [],
            posts: saved?.posts ?? [],
            transactions: saved?.transactions ?? [],
            negotiations: saved?.negotiations ?? [],
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (active && data?.ok && data?.state) {
            applyServerState(data.state);
          }
        }
      } catch {
        // Offline / fallback to local state
      } finally {
        if (active) {
          bootstrappedRef.current = true;
        }
      }
    };

    bootstrap();

    const intervalId = window.setInterval(async () => {
      if (!bootstrappedRef.current) return;
      try {
        const res = await fetch('/api/campus-state');
        if (res.ok) {
          const data = await res.json();
          if (active && data?.ok && data?.state) {
            applyServerState(data.state);
          }
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 3500);

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          registeredAccounts,
          resources,
          requests,
          posts,
          categories,
          wishlist,
          recentlyViewed,
          blockedUsers,
          transactions,
          negotiations,
          visitLogs,
          searchLogs,
          messages,
          notifications,
          reports,
          announcement,
        })
      );
    } catch {
      // Ignore storage quota errors
    }

    if (!bootstrappedRef.current) return;
    if (skipNextPushRef.current) {
      skipNextPushRef.current = false;
      return;
    }

    fetch('/api/campus-state', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resources,
        requests,
        posts,
        categories,
        transactions,
        negotiations,
        searchLogs,
        messages,
        notifications,
        reports,
        announcement,
      }),
    }).catch(() => {
      // Ignore network errors; localStorage retains state
    });
  }, [
    registeredAccounts,
    resources,
    requests,
    posts,
    categories,
    wishlist,
    recentlyViewed,
    blockedUsers,
    transactions,
    negotiations,
    visitLogs,
    searchLogs,
    messages,
    notifications,
    reports,
    announcement,
  ]);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    const id = Date.now();
    setToast({ msg, type, id });
    window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 3600);
  };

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

  const recordVisitor = (student: StudentUser) => {
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
    setVisitLogs((prev) => {
      const idx = prev.findIndex((v) => v.email.toLowerCase() === student.email.toLowerCase());
      if (idx >= 0) {
        const updated = [...prev];
        updated[idx] = {
          ...updated[idx],
          name: student.name,
          department: student.department,
          phone: student.phone || updated[idx].phone,
          whatsapp: student.whatsapp || updated[idx].whatsapp,
          visitCount: updated[idx].visitCount + 1,
          lastVisitedAt: stamp,
        };
        return updated;
      }
      return [
        {
          email: student.email,
          name: student.name,
          department: student.department,
          phone: student.phone,
          whatsapp: student.whatsapp,
          visitCount: 1,
          lastVisitedAt: stamp,
        },
        ...prev,
      ];
    });
  };

  const recordSearchLog = (query: string, department = 'All', category = 'All') => {
    if (!user) return;
    const trimmed = query.trim();
    if (!trimmed && department === 'All' && category === 'All') return;
    const entry: SearchLog = {
      id: `srch-${Date.now()}`,
      userName: user.name,
      userEmail: user.email,
      query: trimmed || `[Filter] Dept: ${department}, Cat: ${category}`,
      department,
      category,
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 16),
    };
    setSearchLogs((prev) => [entry, ...prev].slice(0, 100));
  };

  // Keep user profile edits synced with registeredAccounts and visitor logs
  useEffect(() => {
    if (!user) return;
    setRegisteredAccounts((prev) =>
      prev.map((acc) =>
        acc.email.toLowerCase() === user.email.toLowerCase()
          ? {
              ...acc,
              name: user.name,
              department: user.department,
              academicYear: user.academicYear,
              semester: user.semester,
              phone: user.phone || acc.phone,
              whatsapp: user.whatsapp || acc.whatsapp,
              greenPoints: user.greenPoints,
            }
          : acc
      )
    );
  }, [user]);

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

  const loggedInMembersCount = useMemo(() => {
    const uniqueEmails = new Set<string>();
    registeredAccounts.forEach((acc) => {
      if (acc.email) uniqueEmails.add(acc.email.trim().toLowerCase());
    });
    visitLogs.forEach((v) => {
      if (v.email) uniqueEmails.add(v.email.trim().toLowerCase());
    });
    if (user?.email) uniqueEmails.add(user.email.trim().toLowerCase());
    return uniqueEmails.size;
  }, [registeredAccounts, visitLogs, user]);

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
    setResources((prev) => prev.map((r) => (r.id === id ? { ...r, views: r.views + 1 } : r)));
  };

  const addOrUpdateResource = (form: AddResourceInput): boolean => {
    if (!requirePsgUser() || !user) return false;
    const originalPrice = Number(form.originalPrice) || 0;
    const expectedPrice = form.action === 'Sell' || form.action === 'Rent' ? Number(form.price) || 0 : 0;
    const sellerPhone = (form.sellerPhone ?? user.phone ?? '').trim();
    const sellerWhatsapp = (form.sellerWhatsapp ?? user.whatsapp ?? sellerPhone).trim();

    if (!sellerPhone || !sellerWhatsapp) {
      showToast('Please enter both your Phone Number and WhatsApp Number so buyers can contact you.', 'error');
      return false;
    }

    if (sellerPhone !== user.phone || sellerWhatsapp !== user.whatsapp) {
      setUser((u) => (u ? { ...u, phone: sellerPhone, whatsapp: sellerWhatsapp } : u));
    }

    if (form.action === 'Sell' && originalPrice > 0 && expectedPrice >= originalPrice) {
      showToast(
        `Selling price (₹${expectedPrice}) should be affordable and lower than Original MRP (₹${originalPrice}).`,
        'error'
      );
      return false;
    }

    if ((form.action === 'Sell' || form.action === 'Rent') && expectedPrice > PRICE_RULES.HARD_CAMPUS_CAP_INR) {
      showToast(`Price exceeds campus affordability ceiling of ₹${PRICE_RULES.HARD_CAMPUS_CAP_INR}.`, 'error');
      return false;
    }

    if (form.id) {
      setResources((prev) =>
        prev.map((r) =>
          r.id === form.id
            ? {
                ...r,
                name: form.name,
                description: form.description,
                category: form.category,
                images: form.images && form.images.length > 0 ? form.images : r.images,
                videos: form.videos ?? r.videos,
                originalPrice,
                price: expectedPrice,
                negotiable: form.negotiable ?? r.negotiable,
                rentPeriodUnit: form.action === 'Rent' ? form.rentPeriodUnit || 'week' : undefined,
                rentMaxDuration: form.action === 'Rent' ? form.rentMaxDuration || 'Up to 1 Semester' : undefined,
                damageFineAmount: form.action === 'Rent' ? Number(form.damageFineAmount) || 300 : undefined,
                damageFinePolicy:
                  form.action === 'Rent'
                    ? form.damageFinePolicy?.trim() ||
                      'If the rented resource is damaged, the buyer must pay the damage fine to the seller.'
                    : undefined,
                sellerPhone,
                sellerWhatsapp,
                condition: form.condition,
                department: form.department,
                academicYear: form.academicYear,
                semester: form.semester,
                quantity: Number(form.quantity) || 1,
                action: form.action,
                deposit: form.action === 'Borrow' || form.action === 'Rent' ? Number(form.deposit) || 0 : 0,
                borrowDuration: form.action === 'Borrow' ? form.borrowDuration || '14 Days' : '',
                borrowConditions:
                  form.action === 'Borrow' || form.action === 'Rent' ? form.borrowConditions || '' : '',
                availabilityWindow:
                  form.action === 'Borrow' || form.action === 'Rent' ? form.availabilityWindow || '' : '',
                exchangeFor: form.action === 'Exchange' ? form.exchangeFor || '' : '',
              }
            : r
        )
      );
      showToast('Listing updated successfully.');
      return true;
    }

    const fallbackImg = form.category.includes('Calculator')
      ? ASSETS.calculator
      : form.category.includes('Drawing')
      ? ASSETS.drafting
      : form.category.includes('Mechanical')
      ? ASSETS.caliper
      : form.category.includes('Design')
      ? ASSETS.design
      : form.category.includes('Book')
      ? ASSETS.books
      : form.category.includes('Lab')
      ? ASSETS.lab
      : form.category.includes('Civil')
      ? ASSETS.civil
      : form.category.includes('Notes')
      ? ASSETS.notes
      : form.category.includes('Sport')
      ? ASSETS.sports
      : ASSETS.arduino;

    const newItem: ResourceItem = {
      id: `res-${Date.now()}`,
      name: form.name,
      description: form.description,
      category: form.category,
      images: form.images && form.images.length > 0 ? form.images : [fallbackImg],
      videos: form.videos?.filter(Boolean) || [],
      originalPrice,
      price: expectedPrice,
      negotiable: form.negotiable ?? true,
      rentPeriodUnit: form.action === 'Rent' ? form.rentPeriodUnit || 'week' : undefined,
      rentMaxDuration: form.action === 'Rent' ? form.rentMaxDuration || 'Up to 1 Semester' : undefined,
      damageFineAmount: form.action === 'Rent' ? Number(form.damageFineAmount) || 300 : undefined,
      damageFinePolicy:
        form.action === 'Rent'
          ? form.damageFinePolicy?.trim() ||
            'If the rented resource is damaged, the buyer must pay the damage fine to the seller.'
          : undefined,
      deposit: form.action === 'Borrow' || form.action === 'Rent' ? Number(form.deposit) || 0 : 0,
      borrowDuration: form.action === 'Borrow' ? form.borrowDuration || '14 Days' : '',
      borrowConditions:
        form.action === 'Borrow' || form.action === 'Rent'
          ? form.borrowConditions || 'Return clean and working on PSG iTech campus.'
          : '',
      availabilityWindow:
        form.action === 'Borrow' || form.action === 'Rent' ? form.availabilityWindow || 'Available Immediately' : '',
      exchangeFor: form.action === 'Exchange' ? form.exchangeFor || 'Open to cross-dept swaps' : '',
      condition: form.condition,
      department: form.department,
      academicYear: form.academicYear,
      semester: form.semester,
      quantity: Number(form.quantity) || 1,
      action: form.action,
      sellerId: user.id,
      sellerName: user.name,
      sellerEmail: user.email,
      sellerPhone,
      sellerWhatsapp,
      sellerRating: 5.0,
      verified: true,
      status: 'Available',
      views: 1,
      createdAt: new Date().toISOString().slice(0, 10),
      tags: form.name.toLowerCase().split(/\s+/).slice(0, 5),
    };

    setResources((prev) => [newItem, ...prev]);
    const pts = form.action === 'Donate' ? 100 : 50;
    setUser((u) => (u ? { ...u, greenPoints: u.greenPoints + pts } : u));
    setNotifications((prev) => [
      {
        id: `not-${Date.now()}`,
        text: `Published "${newItem.name}" (${newItem.action}). Earned +${pts} Green Points.`,
        unread: true,
        time: 'Just now',
      },
      ...prev,
    ]);
    showToast(`Resource published! Earned +${pts} Green Points.`);
    return true;
  };

  const updateResourceStatus = (id: string, status: ResourceStatus) => {
    setResources((prev) =>
      prev.map((r) =>
        r.id === id
          ? {
              ...r,
              status,
              quantity: status === 'Sold' ? 0 : status === 'Available' && r.quantity === 0 ? 1 : r.quantity,
            }
          : r
      )
    );
    showToast(`Listing marked as ${status}.`);
  };

  const deleteResource = (id: string) => {
    const target = resources.find((r) => r.id === id);
    const isOwner = target && user && target.sellerId === user.id;
    if (!isOwner && !requireMainCreator()) return;
    setResources((prev) => prev.filter((r) => r.id !== id));
    showToast('Listing removed.');
  };

  const createTransaction = (
    resource: ResourceItem,
    type: 'Purchase' | 'Rent' | 'Donate' | 'Borrow' | 'Exchange',
    extra?: {
      note?: string;
      counterOffer?: string;
      returnDate?: string;
      rentDuration?: string;
      totalAmount?: number;
      buyerPhone?: string;
      buyerWhatsapp?: string;
      paymentMethod?: PaymentMethod;
      paymentReference?: string;
    }
  ) => {
    if (!requirePsgUser() || !user) return;
    if (resource.status === 'Sold') {
      showToast('This product is already Sold.', 'error');
      return;
    }
    const buyerPhone = (extra?.buyerPhone ?? user.phone ?? '').trim();
    const buyerWhatsapp = (extra?.buyerWhatsapp ?? user.whatsapp ?? buyerPhone).trim();
    if (!buyerPhone || !buyerWhatsapp) {
      showToast('Please provide your Phone Number and WhatsApp Number so the seller can contact you.', 'error');
      return;
    }
    if (buyerPhone !== user.phone || buyerWhatsapp !== user.whatsapp) {
      setUser((u) => (u ? { ...u, phone: buyerPhone, whatsapp: buyerWhatsapp } : u));
    }

    const amount = extra?.totalAmount ?? (type === 'Purchase' ? resource.price : 0);
    const paymentMethod = extra?.paymentMethod;
    const isMutualOrCash =
      paymentMethod === 'Cash on Campus Handover' || paymentMethod === 'Mutual Deal (Settle with Owner)';
    const paymentReference =
      extra?.paymentReference ||
      (amount > 0 && paymentMethod && !isMutualOrCash
        ? `TXN-${Date.now().toString().slice(-6)}`
        : undefined);

    const tx: CampusTransaction = {
      id: `tx-${Date.now()}`,
      type,
      resourceId: resource.id,
      resourceName: resource.name,
      fromDept: resource.department,
      toDept: user.department,
      counterpartName: resource.sellerName,
      buyerId: user.id,
      buyerName: user.name,
      buyerEmail: user.email,
      buyerPhone,
      buyerWhatsapp,
      sellerId: resource.sellerId,
      sellerName: resource.sellerName,
      sellerEmail: resource.sellerEmail,
      sellerPhone: resource.sellerPhone,
      sellerWhatsapp: resource.sellerWhatsapp,
      paymentMethod,
      paymentReference,
      status:
        type === 'Purchase'
          ? paymentMethod && !isMutualOrCash
            ? `Sold · Paid via ${paymentMethod}`
            : 'Sold · Purchase Confirmed'
          : type === 'Borrow'
          ? 'Borrow Requested'
          : type === 'Rent'
          ? `Rental Mutual Deal (${extra?.rentDuration || '1 Week'})${paymentMethod ? ` · ${paymentMethod}` : ''}`
          : `${type} Request Sent`,
      borrowStatus: type === 'Borrow' || type === 'Rent' ? 'Requested' : undefined,
      rentDuration: extra?.rentDuration,
      returnDate: extra?.returnDate || (type === 'Borrow' || type === 'Rent' ? '2026-12-12' : undefined),
      handoverPhoto: resource.images?.[0],
      counterOffer: extra?.counterOffer,
      note: extra?.note,
      date: new Date().toISOString().slice(0, 10),
      amount,
    };
    setTransactions((prev) => [tx, ...prev]);

    if (type === 'Purchase') {
      setResources((prev) =>
        prev.map((r) => {
          if (r.id !== resource.id) return r;
          const nextQty = Math.max(0, r.quantity - 1);
          return {
            ...r,
            quantity: nextQty,
            status: nextQty === 0 ? 'Sold' : r.status,
          };
        })
      );
    }

    setUser((u) => (u ? { ...u, greenPoints: u.greenPoints + 25 } : u));
    setNotifications((prev) => [
      {
        id: `not-${Date.now()}`,
        text:
          type === 'Purchase'
            ? `"${resource.name}" marked Sold${paymentMethod ? ` (${paymentMethod})` : ''}! Contact details shared.`
            : `${type} request sent for "${resource.name}" (+25 Green Points).`,
        unread: true,
        time: 'Just now',
      },
      ...prev,
    ]);
    showToast(
      type === 'Purchase'
        ? `"${resource.name}" purchased${paymentMethod ? ` via ${paymentMethod}` : ''} & marked Sold!`
        : `${type} confirmed${paymentMethod ? ` via ${paymentMethod}` : ''} (+25 Green Points).`
    );
  };

  const updateTransactionStatus = (txId: string, status: string, borrowStatus?: BorrowLifecycleStatus) => {
    setTransactions((prev) =>
      prev.map((t) => (t.id === txId ? { ...t, status, borrowStatus: borrowStatus ?? t.borrowStatus } : t))
    );
    showToast(`Updated status to: ${status}`);
  };

  const updateTransactionReturnCheck = (
    txId: string,
    updates: {
      handoverPhoto?: string;
      returnPhoto?: string;
      aiReturnCheck?: AiReturnCheckResult;
    }
  ) => {
    setTransactions((prev) =>
      prev.map((t) =>
        t.id === txId
          ? {
              ...t,
              ...(updates.handoverPhoto !== undefined ? { handoverPhoto: updates.handoverPhoto } : {}),
              ...(updates.returnPhoto !== undefined ? { returnPhoto: updates.returnPhoto } : {}),
              ...(updates.aiReturnCheck !== undefined ? { aiReturnCheck: updates.aiReturnCheck } : {}),
            }
          : t
      )
    );
  };

  const chargeDamageFine = (txId: string, fineAmount: number, damageNote: string) => {
    if (!requirePsgUser() || !user) return;
    const cleanFine = Math.max(1, Number(fineAmount) || 0);
    const note = damageNote.trim() || 'Resource returned with damages to the owner.';
    let targetName = 'Rented Resource';
    setTransactions((prev) =>
      prev.map((t) => {
        if (t.id !== txId) return t;
        targetName = t.resourceName;
        return {
          ...t,
          borrowStatus: 'Returned',
          damageReported: true,
          damageNote: note,
          damageFineAmount: cleanFine,
          damageFineStatus: 'Fine Charged',
          status: `Returned with Damage · Fine ₹${cleanFine} Due to Owner`,
        };
      })
    );
    setNotifications((prev) => [
      {
        id: `not-${Date.now()}`,
        text: `Damage fine of ₹${cleanFine} charged on "${targetName}" — buyer must pay the damage fine to the owner.`,
        unread: true,
        time: 'Just now',
      },
      ...prev,
    ]);
    showToast(`Damage fine of ₹${cleanFine} charged — buyer must pay the owner.`);
  };

  const payDamageFine = (txId: string, paymentMethod: PaymentMethod) => {
    if (!requirePsgUser() || !user) return;
    const ref =
      paymentMethod === 'Cash on Campus Handover' || paymentMethod === 'Mutual Deal (Settle with Owner)'
        ? paymentMethod
        : `FINE-${Date.now().toString().slice(-6)}`;
    let paidAmount = 0;
    let targetName = 'Rented Resource';
    setTransactions((prev) =>
      prev.map((t) => {
        if (t.id !== txId) return t;
        paidAmount = t.damageFineAmount || 0;
        targetName = t.resourceName;
        return {
          ...t,
          damageFineStatus: 'Paid by Buyer',
          damageFinePaymentMethod: paymentMethod,
          damageFinePaymentRef: ref,
          status: `Damage Fine Paid (₹${paidAmount} via ${paymentMethod})`,
        };
      })
    );
    setNotifications((prev) => [
      {
        id: `not-${Date.now()}`,
        text: `Damage fine ₹${paidAmount} paid to seller via ${paymentMethod} for "${targetName}".`,
        unread: true,
        time: 'Just now',
      },
      ...prev,
    ]);
    showToast(`Damage fine of ₹${paidAmount} paid to seller via ${paymentMethod}!`);
  };

  const submitNegotiation = (
    resource: ResourceItem,
    offeredPrice: number,
    message: string,
    buyerPhoneInput?: string,
    buyerWhatsappInput?: string
  ): boolean => {
    if (!requirePsgUser() || !user) return false;
    if (offeredPrice <= 0) {
      showToast('Please enter a valid negotiation price in ₹.', 'error');
      return false;
    }
    const buyerPhone = (buyerPhoneInput ?? user.phone ?? '').trim();
    const buyerWhatsapp = (buyerWhatsappInput ?? user.whatsapp ?? buyerPhone).trim();
    if (!buyerPhone || !buyerWhatsapp) {
      showToast('Please enter your Phone & WhatsApp number so the seller can contact you back.', 'error');
      return false;
    }
    if (buyerPhone !== user.phone || buyerWhatsapp !== user.whatsapp) {
      setUser((u) => (u ? { ...u, phone: buyerPhone, whatsapp: buyerWhatsapp } : u));
    }

    const neg: NegotiationOffer = {
      id: `neg-${Date.now()}`,
      resourceId: resource.id,
      resourceName: resource.name,
      listedPrice: resource.price,
      offeredPrice,
      buyerName: user.name,
      buyerEmail: user.email,
      buyerPhone,
      buyerWhatsapp,
      buyerDept: user.department,
      sellerName: resource.sellerName,
      sellerEmail: resource.sellerEmail,
      sellerPhone: resource.sellerPhone,
      sellerWhatsapp: resource.sellerWhatsapp,
      sellerDept: resource.department,
      message: message.trim() || `Interested at ₹${offeredPrice}. Can we connect on WhatsApp or PSG iTech campus?`,
      status: 'Pending',
      date: new Date().toISOString().slice(0, 10),
    };
    setNegotiations((prev) => [neg, ...prev]);
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-${Date.now()}`,
        withName: `${resource.sellerName} (${resource.department})`,
        text: `[Negotiation Offer: ₹${offeredPrice} for "${resource.name}" · Ph: ${buyerPhone} / WA: ${buyerWhatsapp}] ${neg.message}`,
        sender: 'me',
        time: 'Now',
      },
    ]);
    setNotifications((prev) => [
      {
        id: `not-${Date.now()}`,
        text: `Negotiation offer of ₹${offeredPrice} sent to ${resource.sellerName} (${resource.department}).`,
        unread: true,
        time: 'Just now',
      },
      ...prev,
    ]);
    showToast(`Negotiation offer of ₹${offeredPrice} sent to ${resource.sellerName}!`);
    return true;
  };

  const respondNegotiation = (
    negId: string,
    status: NegotiationOffer['status'],
    counterPrice?: number
  ) => {
    setNegotiations((prev) =>
      prev.map((n) => (n.id === negId ? { ...n, status, counterPrice: counterPrice ?? n.counterPrice } : n))
    );
    showToast(
      status === 'Countered' && counterPrice
        ? `Counteroffer of ₹${counterPrice} sent.`
        : `Negotiation marked ${status}.`
    );
  };

  const addReview = (resourceId: string, rating: number, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    setResources((prev) =>
      prev.map((r) => {
        if (r.id !== resourceId) return r;
        const nextReviews = [
          ...(r.reviews || []),
          {
            id: `rev-${Date.now()}`,
            author: user?.name || 'PSG iTech Student',
            department: user?.department || 'CSE',
            rating,
            text,
            date: new Date().toISOString().slice(0, 10),
          },
        ];
        const avg = Number(
          (nextReviews.reduce((sum, item) => sum + item.rating, 0) / nextReviews.length).toFixed(1)
        );
        return {
          ...r,
          sellerRating: avg,
          reviews: nextReviews,
        };
      })
    );
    showToast('Rating & review added!');
  };

  const addRequest = (reqForm: Omit<ResourceRequest, 'id' | 'requesterName' | 'createdAt' | 'responses'>) => {
    if (!requirePsgUser()) return;
    const newReq: ResourceRequest = {
      ...reqForm,
      id: `req-${Date.now()}`,
      budget: Number(reqForm.budget) || 0,
      requesterName: user?.name || 'PSG iTech Student',
      createdAt: new Date().toISOString().slice(0, 10),
      responses: 0,
    };
    setRequests((prev) => [newReq, ...prev]);
    showToast('Requirement posted on Need It? Board.');
  };

  const respondToRequest = (reqId: string) => {
    if (!requirePsgUser()) return;
    setRequests((prev) => prev.map((r) => (r.id === reqId ? { ...r, responses: r.responses + 1 } : r)));
    showToast('Response sent to PSG iTech requester.');
  };

  const addPost = (postForm: { title: string; body: string; channel: string; type: string }) => {
    if (!requirePsgUser()) return;
    const newPost: CommunityPost = {
      id: `post-${Date.now()}`,
      author: user?.name || 'PSG iTech Student',
      department: user?.department || 'CSE',
      ...postForm,
      likes: 1,
      comments: [],
      createdAt: 'Just now',
    };
    setPosts((prev) => [newPost, ...prev]);
    showToast('Published to PSG iTech Community.');
  };

  const likePost = (postId: string) => {
    setPosts((prev) => prev.map((p) => (p.id === postId ? { ...p, likes: p.likes + 1 } : p)));
  };

  const addComment = (postId: string, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    setPosts((prev) =>
      prev.map((p) =>
        p.id === postId
          ? {
              ...p,
              comments: [
                ...p.comments,
                {
                  id: `c-${Date.now()}`,
                  author: `${user?.name || 'Student'} (${user?.department || 'CSE'})`,
                  text,
                },
              ],
            }
          : p
      )
    );
  };

  const sendMessage = (withName: string, text: string) => {
    if (!requirePsgUser() || !text.trim()) return;
    setMessages((prev) => [...prev, { id: `msg-${Date.now()}`, withName, text, sender: 'me', time: 'Now' }]);
    showToast(`Message sent to ${withName}`);
  };

  const blockUser = (name: string) => {
    setBlockedUsers((prev) => (prev.includes(name) ? prev : [...prev, name]));
    showToast(`Muted / blocked ${name} locally.`);
  };

  const addReport = (target: string, reason: string) => {
    setReports((prev) => [{ id: `rep-${Date.now()}`, target, reason, status: 'Open' }, ...prev]);
    showToast(`Report logged for Main Creator (${MAIN_CREATOR.name}) review.`);
  };

  const resolveReport = (id: string) => {
    if (!requireMainCreator()) return;
    setReports((prev) => prev.map((r) => (r.id === id ? { ...r, status: 'Resolved' } : r)));
    showToast('Report marked resolved.');
  };

  const addCategory = (name: string) => {
    if (!requireMainCreator()) return;
    const trimmed = name.trim();
    if (!trimmed || categories.includes(trimmed)) return;
    setCategories((prev) => [...prev, trimmed]);
    showToast(`Added category "${trimmed}".`);
  };

  const toggleVerifyAccount = (email: string) => {
    if (!requireMainCreator()) return;
    const cleanEmail = email.trim().toLowerCase();
    const targetAcc = registeredAccounts.find((acc) => acc.email.toLowerCase() === cleanEmail);
    const nextVerified = targetAcc ? !targetAcc.verified : true;
    setRegisteredAccounts((prev) =>
      prev.map((acc) => (acc.email.toLowerCase() === cleanEmail ? { ...acc, verified: nextVerified } : acc))
    );
    if (user?.email) {
      fetch('/api/auth/update-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actorEmail: user.email,
          targetEmail: cleanEmail,
          updates: { verified: nextVerified },
        }),
      }).catch(() => {});
    }
    showToast(`Updated verification status for ${email}.`);
  };

  const updateAccountDetails = (
    targetEmail: string,
    updates: Partial<
      Pick<
        RegisteredAccount,
        | 'name'
        | 'regNo'
        | 'department'
        | 'academicYear'
        | 'semester'
        | 'phone'
        | 'whatsapp'
        | 'greenPoints'
        | 'verified'
        | 'password'
        | 'bio'
      >
    >
  ): boolean => {
    const cleanEmail = targetEmail.trim().toLowerCase();
    const isSelf = Boolean(user && user.email.toLowerCase() === cleanEmail);
    if (!isMainCreator && !isSelf) {
      showToast(`Only Main Creator (${MAIN_CREATOR.name}) can modify other accounts.`, 'error');
      return false;
    }
    if (updates.password && updates.password.trim().length > 0 && updates.password.trim().length < 6) {
      showToast('New password must be at least 6 characters long.', 'error');
      return false;
    }

    const sanitizedUpdates: Partial<RegisteredAccount> = {
      ...(updates.name !== undefined ? { name: updates.name.trim() || 'PSG iTech Member' } : {}),
      ...(updates.regNo !== undefined ? { regNo: updates.regNo.trim().toUpperCase() } : {}),
      ...(updates.department !== undefined ? { department: updates.department } : {}),
      ...(updates.academicYear !== undefined ? { academicYear: updates.academicYear } : {}),
      ...(updates.semester !== undefined ? { semester: updates.semester } : {}),
      ...(updates.phone !== undefined ? { phone: updates.phone.trim() } : {}),
      ...(updates.whatsapp !== undefined ? { whatsapp: updates.whatsapp.trim() } : {}),
      ...(updates.bio !== undefined ? { bio: updates.bio.trim() } : {}),
      ...(isMainCreator && updates.greenPoints !== undefined
        ? { greenPoints: Math.max(0, Number(updates.greenPoints) || 0) }
        : {}),
      ...(isMainCreator && updates.verified !== undefined ? { verified: updates.verified } : {}),
      ...(updates.password && updates.password.trim().length >= 6 ? { password: updates.password.trim() } : {}),
    };

    setRegisteredAccounts((prev) =>
      prev.map((acc) => (acc.email.toLowerCase() === cleanEmail ? { ...acc, ...sanitizedUpdates } : acc))
    );

    if (isSelf) {
      const { password: _pw, ...publicUpdates } = sanitizedUpdates;
      setUser((prev) => (prev ? { ...prev, ...publicUpdates } : prev));
    }

    setVisitLogs((prev) =>
      prev.map((v) =>
        v.email.toLowerCase() === cleanEmail
          ? {
              ...v,
              name: sanitizedUpdates.name ?? v.name,
              department: sanitizedUpdates.department ?? v.department,
              phone: sanitizedUpdates.phone ?? v.phone,
              whatsapp: sanitizedUpdates.whatsapp ?? v.whatsapp,
            }
          : v
      )
    );

    if (user?.email) {
      fetch('/api/auth/update-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actorEmail: user.email,
          targetEmail: cleanEmail,
          updates: sanitizedUpdates,
        }),
      }).catch(() => {});
    }

    showToast(`Account details updated for ${cleanEmail}.`);
    return true;
  };

  const updateAnnouncement = (text: string) => {
    if (!requireMainCreator()) return;
    setAnnouncement(text);
    showToast('Top announcement updated by Main Creator.');
  };

  const markNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, unread: false })));
  };

  const registerAccount = async (form: RegisterInput): Promise<{ ok: boolean; error?: string }> => {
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

    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Could not register account.' };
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
    } catch {
      if (registeredAccounts.some((acc) => acc.email.toLowerCase() === cleanEmail)) {
        return {
          ok: false,
          error: 'This PSG iTech email is already registered. Please Sign In or use Forgot Password.',
        };
      }
      const creator = getCreatorByEmail(cleanEmail);
      const mainCreator = isMainCreatorEmail(cleanEmail);
      const phone = form.phone.trim();
      const whatsapp = form.whatsapp.trim() || phone;

      const newAcc: RegisteredAccount = {
        id: creator ? `creator-${cleanEmail.split('@')[0]}` : `stu-${Date.now()}`,
        name: form.name.trim() || creator?.name || cleanEmail.split('@')[0],
        email: cleanEmail,
        regNo: form.regNo.trim().toUpperCase() || cleanEmail.split('@')[0].toUpperCase(),
        password: form.password,
        phone,
        whatsapp,
        department: form.department,
        academicYear: form.academicYear,
        semester: form.semester,
        role: mainCreator ? 'admin' : 'student',
        verified: true,
        greenPoints: 100,
        bio: creator
          ? `${creator.role} of RE:SOURCE · ${COLLEGE_INFO.shortName}`
          : `Verified ${COLLEGE_INFO.shortName} member.`,
        createdAt: new Date().toISOString().slice(0, 10),
      };

      const { password: _pw, createdAt: _ca, ...sessionUser } = newAcc;
      setRegisteredAccounts((prev) => [newAcc, ...prev]);
      setUser(sessionUser);
      recordVisitor(sessionUser);
      setAuthModalOpen(false);
      showToast(
        mainCreator
          ? `Welcome Main Creator ${sessionUser.name}! Account created and full access unlocked.`
          : `Account created! Welcome to RE:SOURCE PSG iTech, ${sessionUser.name}.`
      );
      return { ok: true };
    }
  };

  const loginWithPassword = async (
    email: string,
    password: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!isPsgCollegeEmail(email)) {
      return {
        ok: false,
        error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
      };
    }
    const cleanEmail = email.trim().toLowerCase();

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Sign in failed.' };
      }
      if (data.state) applyServerState(data.state);
      const sessionUser: StudentUser = data.user;
      setUser(sessionUser);
      setAuthModalOpen(false);
      showToast(`Signed in as ${sessionUser.name} (${sessionUser.email}).`);
      return { ok: true };
    } catch {
      const account = registeredAccounts.find((acc) => acc.email.toLowerCase() === cleanEmail);
      if (!account) {
        return {
          ok: false,
          error: 'No account found with this PSG iTech email. Please click "Create Account / Set Password" first.',
        };
      }
      if (account.password && account.password !== password) {
        return {
          ok: false,
          error: 'Incorrect password. Please check your password or use "Forgot Password".',
        };
      }

      const { password: _pw, createdAt: _ca, ...sessionUser } = account;
      setUser(sessionUser);
      recordVisitor(sessionUser);
      setAuthModalOpen(false);
      showToast(`Signed in as ${sessionUser.name} (${sessionUser.email}).`);
      return { ok: true };
    }
  };

  const requestPasswordReset = async (
    email: string
  ): Promise<{ ok: boolean; code?: string; error?: string }> => {
    if (!isPsgCollegeEmail(email)) {
      return {
        ok: false,
        error: `Please enter a valid ${COLLEGE_INFO.allowedEmailDomain} email address.`,
      };
    }
    const cleanEmail = email.trim().toLowerCase();

    try {
      const res = await fetch('/api/auth/request-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Could not issue reset code.' };
      }
      showToast(`Verification code sent for ${cleanEmail}.`);
      return { ok: true, code: data.code };
    } catch {
      const exists = registeredAccounts.some((acc) => acc.email.toLowerCase() === cleanEmail);
      if (!exists) {
        return {
          ok: false,
          error: 'No registered account found for this PSG iTech email. Create an account first.',
        };
      }
      const code = String(Math.floor(100000 + Math.random() * 900000));
      showToast(`Verification code sent for ${cleanEmail}.`);
      return { ok: true, code };
    }
  };

  const resetPasswordWithCode = async (
    email: string,
    newPassword: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (newPassword.length < 6) {
      return { ok: false, error: 'New password must be at least 6 characters long.' };
    }
    const cleanEmail = email.trim().toLowerCase();
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, newPassword }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        return { ok: false, error: data?.error || 'Could not reset password.' };
      }
    } catch {
      setRegisteredAccounts((prev) =>
        prev.map((acc) => (acc.email.toLowerCase() === cleanEmail ? { ...acc, password: newPassword } : acc))
      );
    }
    showToast('Password updated successfully! You can now sign in with your new password.');
    return { ok: true };
  };

  const logoutUser = () => {
    saveSession(null);
    setUser(null);
    showToast('Signed out. Log in with a @psgitech.ac.in email to continue.');
  };

  return (
    <AppContext.Provider
      value={{
        user,
        setUser,
        registeredAccounts,
        isCreator,
        isMainCreator,
        resources,
        requests,
        posts,
        categories,
        wishlist,
        recentlyViewed,
        transactions,
        negotiations,
        visitLogs,
        searchLogs,
        messages,
        notifications,
        reports,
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
        payDamageFine,
        submitNegotiation,
        respondNegotiation,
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
        toggleVerifyAccount,
        updateAccountDetails,
        markNotificationsRead,
        loggedInMembersCount,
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
