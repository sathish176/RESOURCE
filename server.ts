import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Type } from '@google/genai';
import {
  ALL_CREATORS,
  CATEGORIES,
  COLLEGE_INFO,
  DEPARTMENTS,
  getCreatorByEmail,
  INITIAL_POSTS,
  INITIAL_REQUESTS,
  INITIAL_RESOURCES,
  isMainCreatorEmail,
  isPsgCollegeEmail,
} from './src/data/mockData.ts';
import type {
  ActiveSessionInfo,
  AppNotification,
  BorrowLifecycleStatus,
  CampusTransaction,
  CommunityPost,
  DirectMessage,
  LeaderboardEntry,
  LoginEvent,
  MediationCase,
  ModerationReport,
  NegotiationHistoryEntry,
  NegotiationOffer,
  PaymentMethod,
  PaymentOrder,
  PublicMetrics,
  RegisteredAccount,
  ResourceItem,
  ResourceRequest,
  SearchLog,
  SellerPayoutAccount,
  SellerPayoutStatus,
  SettlementMode,
  SettlementStatus,
  StudentUser,
  VisitorLog,
} from './src/types/index.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
const SESSION_COOKIE_NAME = 'resource_session';
const SESSION_TTL_MS = 10 * 60 * 1000; // 10 minutes inactivity / closed timeout

interface StoredSession extends ActiveSessionInfo {
  tokenHash: string;
  expiresAt: number;
}

interface PasswordResetRecord {
  codeHash: string;
  expiresAt: number;
  attempts: number;
}

interface CampusState {
  registeredAccounts: RegisteredAccount[];
  sessions: StoredSession[];
  loginEvents: LoginEvent[];
  passwordResets: Record<string, PasswordResetRecord>;
  visitLogs: VisitorLog[];
  resources: ResourceItem[];
  requests: ResourceRequest[];
  posts: CommunityPost[];
  categories: string[];
  transactions: CampusTransaction[];
  negotiations: NegotiationOffer[];
  paymentOrders: PaymentOrder[];
  mediationCases: MediationCase[];
  searchLogs: SearchLog[];
  messages: DirectMessage[];
  notifications: AppNotification[];
  reports: ModerationReport[];
  announcement: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '.data');
const STATE_FILE = path.join(DATA_DIR, 'campus-state.json');

const DEFAULT_ANNOUNCEMENT =
  'Exclusively for PSG Institute of Technology and Applied Research (@psgitech.ac.in) · GPay, PhonePe, Paytm & UPI Accepted · Direct Phone & WhatsApp Contact.';

// --- Password & Token Hashing (Node built-in crypto, never plaintext) ---
function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(plain, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(plain: string, storedHash?: string): boolean {
  if (!storedHash) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hexHash] = parts;
  if (!salt || !hexHash) return false;
  const expected = Buffer.from(hexHash, 'hex');
  const actual = crypto.scryptSync(plain, salt, 64);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function safeTimingEqualHex(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function nowStamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 16);
}

function createDefaultState(): CampusState {
  return {
    registeredAccounts: [],
    sessions: [],
    loginEvents: [],
    passwordResets: {},
    visitLogs: [],
    resources: [...INITIAL_RESOURCES],
    requests: [...INITIAL_REQUESTS],
    posts: [...INITIAL_POSTS],
    categories: [...CATEGORIES],
    transactions: [],
    negotiations: [],
    paymentOrders: [],
    mediationCases: [],
    searchLogs: [],
    messages: [],
    notifications: [],
    reports: [],
    announcement: DEFAULT_ANNOUNCEMENT,
  };
}

function loadStateFromDisk(): CampusState {
  const base = createDefaultState();
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CampusState>;
      let migrated = false;

      const rawAccounts = Array.isArray(parsed.registeredAccounts) ? parsed.registeredAccounts : [];
      const registeredAccounts: RegisteredAccount[] = rawAccounts.map((acc) => {
        const cleanEmail = String(acc.email || '').trim().toLowerCase();
        const role = isMainCreatorEmail(cleanEmail) ? 'admin' : 'student';
        if (acc.password && !acc.passwordHash) {
          migrated = true;
          const hashed = hashPassword(acc.password);
          const { password: _removed, ...rest } = acc;
          return { ...rest, email: cleanEmail, role, passwordHash: hashed };
        }
        if (acc.password) {
          migrated = true;
          const { password: _removed, ...rest } = acc;
          return { ...rest, email: cleanEmail, role };
        }
        return { ...acc, email: cleanEmail, role };
      });

      const state: CampusState = {
        ...base,
        ...parsed,
        registeredAccounts,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        loginEvents: Array.isArray(parsed.loginEvents) ? parsed.loginEvents : [],
        passwordResets:
          parsed.passwordResets && typeof parsed.passwordResets === 'object' ? parsed.passwordResets : {},
        visitLogs: Array.isArray(parsed.visitLogs) ? parsed.visitLogs : [],
        resources: Array.isArray(parsed.resources) ? parsed.resources : base.resources,
        requests: Array.isArray(parsed.requests) ? parsed.requests : base.requests,
        posts: Array.isArray(parsed.posts) ? parsed.posts : base.posts,
        categories:
          Array.isArray(parsed.categories) && parsed.categories.length > 0 ? parsed.categories : base.categories,
        transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
        negotiations: Array.isArray(parsed.negotiations) ? parsed.negotiations : [],
        paymentOrders: Array.isArray(parsed.paymentOrders) ? parsed.paymentOrders : [],
        mediationCases: Array.isArray(parsed.mediationCases) ? parsed.mediationCases : [],
        searchLogs: Array.isArray(parsed.searchLogs) ? parsed.searchLogs : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        announcement: typeof parsed.announcement === 'string' ? parsed.announcement : base.announcement,
      };

      if (migrated) {
        try {
          fs.mkdirSync(DATA_DIR, { recursive: true });
          fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
        } catch {
          // Ignore migration write error
        }
      }
      return state;
    }
  } catch (err) {
    console.warn('[RE:SOURCE] Failed to read saved campus state, using defaults:', err);
  }
  return base;
}

let campusState: CampusState = loadStateFromDisk();

function persistState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(campusState, null, 2), 'utf-8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch (err) {
    console.warn('[RE:SOURCE] Failed to persist campus state:', err);
  }
}

function maskPayoutAccount(p?: SellerPayoutAccount): SellerPayoutAccount | undefined {
  if (!p) return undefined;
  return {
    legalName: p.legalName,
    bankAccountLast4: p.bankAccountLast4 ? String(p.bankAccountLast4).slice(-4) : undefined,
    ifscCode: p.ifscCode,
    upiVpa: p.upiVpa,
    paymentQrImage: p.paymentQrImage,
    qrUpdatedAt: p.qrUpdatedAt,
    razorpayAccountId: p.razorpayAccountId,
    status: p.status,
    routeVerified: Boolean(p.routeVerified),
    lastCheckedAt: p.lastCheckedAt,
    statusNote: p.statusNote,
  };
}

function sanitizeSafeImageDataUrl(raw: unknown, maxLen = 4_000_000): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  const trimmed = String(raw).trim();
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > maxLen) {
    return { ok: false, error: 'Image file is too large. Please upload a smaller screenshot (under 3 MB).' };
  }
  const match = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Only PNG, JPG, WEBP, or GIF image uploads are allowed.' };
  }
  return { ok: true, value: trimmed };
}

function sanitizeAccount(acc: RegisteredAccount): RegisteredAccount {
  const { password: _pw, passwordHash: _ph, ...safe } = acc;
  return { ...safe, password: '', payoutAccount: maskPayoutAccount(acc.payoutAccount) };
}

function toSessionUser(acc: RegisteredAccount): StudentUser {
  const { password: _pw, passwordHash: _ph, createdAt: _ca, ...sessionUser } = acc;
  return {
    ...sessionUser,
    payoutAccount: maskPayoutAccount(acc.payoutAccount),
    role: isMainCreatorEmail(acc.email) ? 'admin' : 'student',
  };
}

function pruneExpiredSessions(): boolean {
  const now = Date.now();
  const active: StoredSession[] = [];
  let changed = false;

  for (const s of campusState.sessions) {
    if (s.expiresAt > now && now - s.lastActiveAt < SESSION_TTL_MS) {
      active.push(s);
    } else {
      changed = true;
      campusState.loginEvents = [
        {
          id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          email: s.email,
          name: s.name,
          department: s.department,
          event: 'expired' as const,
          timestamp: nowStamp(),
          deviceLabel: s.deviceLabel,
        },
        ...campusState.loginEvents,
      ].slice(0, 400);
    }
  }

  if (changed) {
    campusState.sessions = active;
    persistState();
  }
  return changed;
}

function getPublicMetrics(): PublicMetrics {
  pruneExpiredSessions();
  const activeEmails = new Set(campusState.sessions.map((s) => s.email.trim().toLowerCase()));
  return {
    totalRegisteredUsers: campusState.registeredAccounts.length,
    activeLoggedInUsers: activeEmails.size,
    totalActiveSessions: campusState.sessions.length,
    totalListings: campusState.resources.length,
    totalOrders: campusState.transactions.length,
  };
}

function getSafeLeaderboard(): LeaderboardEntry[] {
  return campusState.registeredAccounts.map((acc) => ({
    id: acc.id,
    name: acc.name,
    email: acc.email,
    department: acc.department,
    greenPoints: acc.greenPoints,
    verified: acc.verified,
  }));
}

function upsertVisitLog(student: StudentUser) {
  const stamp = nowStamp();
  const cleanEmail = student.email.trim().toLowerCase();
  const idx = campusState.visitLogs.findIndex((v) => v.email.toLowerCase() === cleanEmail);
  if (idx >= 0) {
    const existing = campusState.visitLogs[idx];
    campusState.visitLogs[idx] = {
      ...existing,
      name: student.name,
      department: student.department,
      phone: student.phone || existing.phone,
      whatsapp: student.whatsapp || existing.whatsapp,
      visitCount: existing.visitCount + 1,
      lastVisitedAt: stamp,
    };
  } else {
    campusState.visitLogs.unshift({
      email: cleanEmail,
      name: student.name,
      department: student.department,
      phone: student.phone,
      whatsapp: student.whatsapp,
      visitCount: 1,
      lastVisitedAt: stamp,
    });
  }
}

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = decodeURIComponent(part.slice(eq + 1).trim());
    out[key] = val;
  }
  return out;
}

function extractDeviceLabel(req: Request): string {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua) return 'Browser';
  if (/android/i.test(ua)) return 'Android';
  if (/iphone|ipad|ios/i.test(ua)) return 'iOS';
  if (/windows/i.test(ua)) return 'Windows';
  if (/macintosh|mac os/i.test(ua)) return 'macOS';
  if (/linux/i.test(ua)) return 'Linux';
  return 'Web Browser';
}

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  return (
    req.secure ||
    fwdProto.includes('https') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://') ||
    fwdHost.endsWith('.run.app') ||
    Boolean(process.env.K_SERVICE && process.env.APP_URL?.startsWith('https://'))
  );
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractToken(req: Request): string | null {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

interface AuthedRequest extends Request {
  authUser?: StudentUser;
  authSession?: StoredSession;
  rawBody?: Buffer;
}

function resolveAuthSession(req: AuthedRequest): { user: StudentUser; session: StoredSession } | null {
  pruneExpiredSessions();
  const token = extractToken(req);
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
  if (!sess) return null;
  const account = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === sess.email.toLowerCase());
  if (!account) return null;
  return { user: toSessionUser(account), session: sess };
}

function verifyMutationOrigin(req: Request): boolean {
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) return true;
  if (req.headers['x-requested-with'] === 'RE-SOURCE') return true;
  const origin = String(req.headers.origin || '');
  if (!origin) return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  try {
    const originHost = new URL(origin).host;
    return originHost === host;
  } catch {
    return false;
  }
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !verifyMutationOrigin(req)) {
    return res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
  }
  const resolved = resolveAuthSession(req);
  if (!resolved) {
    return res.status(401).json({ ok: false, error: 'Authentication required. Please sign in with @psgitech.ac.in.' });
  }
  resolved.session.lastActiveAt = Date.now();
  resolved.session.expiresAt = Date.now() + SESSION_TTL_MS;
  req.authUser = resolved.user;
  req.authSession = resolved.session;
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (!req.authUser || !isMainCreatorEmail(req.authUser.email)) {
      return res.status(403).json({ ok: false, error: 'Forbidden: Main Creator admin privileges required.' });
    }
    next();
  });
}

function isParticipant(
  emailOrId: { buyerEmail?: string; buyerId?: string; sellerEmail?: string; sellerId?: string },
  user: StudentUser
): boolean {
  const uEmail = user.email.trim().toLowerCase();
  return (
    emailOrId.buyerId === user.id ||
    emailOrId.sellerId === user.id ||
    (Boolean(emailOrId.buyerEmail) && emailOrId.buyerEmail!.trim().toLowerCase() === uEmail) ||
    (Boolean(emailOrId.sellerEmail) && emailOrId.sellerEmail!.trim().toLowerCase() === uEmail)
  );
}

function findSellerAccount(sellerId?: string, sellerEmail?: string): RegisteredAccount | undefined {
  const cleanEmail = sellerEmail?.trim().toLowerCase();
  if (cleanEmail) {
    const byEmail = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === cleanEmail);
    if (byEmail) return byEmail;
  }
  if (sellerId) {
    return campusState.registeredAccounts.find((a) => a.id === sellerId);
  }
  return undefined;
}

function buildScopedStateForUser(user: StudentUser) {
  const isAdmin = isMainCreatorEmail(user.email);
  const uEmail = user.email.trim().toLowerCase();
  const metrics = getPublicMetrics();
  const routeEnabled = getRazorpayConfig().routeEnabled;

  // Attach safe public settlement readiness flags & seller QR code to listings without exposing any bank account/IFSC numbers
  const safeResources = campusState.resources.map((r) => {
    const sellerAcc = findSellerAccount(r.sellerId, r.sellerEmail);
    const payout = sellerAcc?.payoutAccount;
    const sellerPaymentQr = r.sellerPaymentQr || payout?.paymentQrImage;
    const sellerUpiId = payout?.upiVpa;
    return {
      ...r,
      sellerPayoutConfigured: Boolean(payout?.bankAccountLast4),
      sellerRouteVerified: Boolean(routeEnabled && payout?.routeVerified && payout?.razorpayAccountId),
      sellerPaymentQr,
      sellerUpiId,
      sellerQrConfigured: Boolean(sellerPaymentQr || sellerUpiId),
    };
  });

  return {
    metrics,
    resources: safeResources,
    requests: campusState.requests,
    posts: campusState.posts,
    categories: campusState.categories,
    announcement: campusState.announcement,
    leaderboard: getSafeLeaderboard(),
    transactions: isAdmin
      ? campusState.transactions
      : campusState.transactions.filter((tx) => isParticipant(tx, user)),
    negotiations: isAdmin
      ? campusState.negotiations
      : campusState.negotiations.filter((neg) => isParticipant(neg, user)),
    paymentOrders: isAdmin
      ? campusState.paymentOrders
      : campusState.paymentOrders.filter((ord) => isParticipant(ord, user)),
    mediationCases: campusState.mediationCases.filter((mc) => isParticipant(mc, user)),
    notifications: campusState.notifications.filter(
      (n) => !n.recipientEmail || n.recipientEmail.trim().toLowerCase() === uEmail
    ),
    messages: campusState.messages,
  };
}

function pushNotification(text: string, recipientEmail?: string) {
  campusState.notifications = [
    {
      id: `not-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      recipientEmail: recipientEmail?.trim().toLowerCase(),
      text,
      unread: true,
      time: nowStamp(),
    },
    ...campusState.notifications,
  ].slice(0, 200);
}

// --- Gemini Helpers ---
function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseDataUrlOrLocalAsset(
  input: string,
  baseDir: string,
  fallbackMime = 'image/jpeg'
): { data: string; mimeType: string } | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;

  const dataUrlMatch = /^data:([^;]+);base64,(.+)$/i.exec(trimmed);
  if (dataUrlMatch) {
    return {
      mimeType: dataUrlMatch[1] || fallbackMime,
      data: dataUrlMatch[2],
    };
  }

  if (!trimmed.startsWith('http') && !trimmed.startsWith('/') && trimmed.length > 100 && !trimmed.includes(' ')) {
    return { mimeType: fallbackMime, data: trimmed };
  }

  if (trimmed.startsWith('/src/') || trimmed.startsWith('/assets/')) {
    const cleanRel = trimmed.replace(/^\/+/, '');
    const candidates = [path.resolve(baseDir, cleanRel), path.resolve(baseDir, 'dist', cleanRel)];
    for (const filePath of candidates) {
      const normalized = path.resolve(filePath);
      if (
        (normalized.startsWith(baseDir + path.sep) || normalized === baseDir) &&
        fs.existsSync(normalized) &&
        fs.statSync(normalized).isFile()
      ) {
        const ext = path.extname(normalized).toLowerCase();
        const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        return {
          mimeType,
          data: fs.readFileSync(normalized).toString('base64'),
        };
      }
    }
  }

  return null;
}

async function withGeminiRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable = /429|503|500|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(msg);
      if (!retryable || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}

// --- Razorpay & Razorpay Route Helpers (credentials exclusively from process.env) ---
function getRazorpayConfig() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const configured = Boolean(keyId && keySecret);
  const routeEnabled = configured && String(process.env.RAZORPAY_ROUTE_ENABLED || '').toLowerCase() === 'true';
  return {
    configured,
    routeEnabled,
    keyId,
    keySecret,
    webhookSecret,
    mode: keyId.startsWith('rzp_live_') ? 'live' : 'test',
  };
}

function mapRazorpayAccountStatus(rawStatus?: string): SellerPayoutStatus {
  const s = String(rawStatus || '').toLowerCase();
  if (s === 'activated') return 'activated';
  if (s === 'under_review') return 'under_review';
  if (s === 'needs_clarification' || s === 'suspended') return 'needs_clarification';
  return 'pending_kyc';
}

function awardGreenPoints(email: string | undefined, pts: number) {
  if (!email || pts <= 0) return;
  const clean = email.trim().toLowerCase();
  campusState.registeredAccounts = campusState.registeredAccounts.map((acc) =>
    acc.email.toLowerCase() === clean ? { ...acc, greenPoints: acc.greenPoints + pts } : acc
  );
}

function finalizePaidOrder(
  order: PaymentOrder,
  gatewayPaymentId: string,
  razorpayTransferId?: string
): { order: PaymentOrder; tx?: CampusTransaction } {
  // Idempotent: if already finalized, return existing transaction without duplicating
  if (order.status === 'Paid' && order.transactionId) {
    const existingTx = campusState.transactions.find((t) => t.id === order.transactionId);
    return { order, tx: existingTx };
  }

  order.status = 'Paid';
  order.gatewayPaymentId = gatewayPaymentId;
  order.paidAt = nowStamp();
  if (razorpayTransferId) {
    order.razorpayTransferId = razorpayTransferId;
  }

  const finalSettlementStatus: SettlementStatus =
    order.settlementMode === 'seller_qr_direct'
      ? 'Confirmed by Seller'
      : order.settlementMode === 'razorpay_route_transfer'
      ? order.settlementStatus === 'Settled to Seller'
        ? 'Settled to Seller'
        : 'Transfer Initiated'
      : order.settlementMode === 'campus_handover'
      ? 'Campus Handover'
      : 'Awaiting Seller KYC';
  order.settlementStatus = finalSettlementStatus;

  if (order.actionType === 'Fine' && order.fineTxId) {
    let targetTx: CampusTransaction | undefined;
    campusState.transactions = campusState.transactions.map((t) => {
      if (t.id !== order.fineTxId) return t;
      targetTx = {
        ...t,
        damageFineStatus: 'Paid by Buyer',
        damageFinePaymentMethod: order.paymentMethod,
        damageFinePaymentRef: gatewayPaymentId,
        paymentOrderId: order.id,
        paymentStatus: 'Paid',
        settlementSellerId: order.settlementSellerId || order.sellerId,
        settlementSellerName: order.settlementSellerName || order.sellerName,
        settlementSellerEmail: order.settlementSellerEmail || order.sellerEmail,
        settlementMode: order.settlementMode,
        settlementStatus: finalSettlementStatus,
        settlementNote: order.settlementNote,
        razorpayAccountId: order.razorpayAccountId,
        razorpayTransferId: order.razorpayTransferId,
        status: `Damage Fine Paid (₹${order.amountInr} via ${order.paymentMethod})`,
      };
      return targetTx;
    });
    campusState.mediationCases = campusState.mediationCases.map((mc) =>
      mc.transactionId === order.fineTxId ? { ...mc, status: 'Paid', updatedAt: nowStamp() } : mc
    );
    order.transactionId = order.fineTxId;
    pushNotification(
      `Damage fine ₹${order.amountInr} paid by ${order.buyerName} (${order.paymentMethod}, ${gatewayPaymentId}). Settlement: ${finalSettlementStatus}.`,
      order.sellerEmail
    );
    pushNotification(
      `Your damage fine payment of ₹${order.amountInr} for "${order.resourceName}" is verified.`,
      order.buyerEmail
    );
    persistState();
    return { order, tx: targetTx };
  }

  const resource = campusState.resources.find((r) => r.id === order.resourceId);
  const txId = order.transactionId || `tx-${Date.now()}`;
  const tx: CampusTransaction = {
    id: txId,
    type: order.actionType === 'Rent' ? 'Rent' : 'Purchase',
    resourceId: order.resourceId,
    resourceName: order.resourceName,
    fromDept: resource?.department || 'CSE',
    toDept:
      campusState.registeredAccounts.find((a) => a.email.toLowerCase() === order.buyerEmail.toLowerCase())
        ?.department || 'CSE',
    counterpartName: order.sellerName,
    buyerId: order.buyerId,
    buyerName: order.buyerName,
    buyerEmail: order.buyerEmail,
    buyerPhone: order.buyerPhone,
    buyerWhatsapp: order.buyerWhatsapp,
    sellerId: order.sellerId,
    sellerName: order.sellerName,
    sellerEmail: order.sellerEmail,
    sellerPhone: resource?.sellerPhone,
    sellerWhatsapp: resource?.sellerWhatsapp,
    paymentMethod: order.paymentMethod,
    paymentReference: gatewayPaymentId,
    paymentProofImage: order.paymentProofImage,
    paymentOrderId: order.id,
    paymentStatus: 'Paid',
    settlementSellerId: order.settlementSellerId || order.sellerId,
    settlementSellerName: order.settlementSellerName || order.sellerName,
    settlementSellerEmail: order.settlementSellerEmail || order.sellerEmail,
    settlementMode: order.settlementMode,
    settlementStatus: finalSettlementStatus,
    settlementNote: order.settlementNote,
    razorpayAccountId: order.razorpayAccountId,
    razorpayTransferId: order.razorpayTransferId,
    negotiationId: order.negotiationId,
    status:
      order.actionType === 'Rent'
        ? `Rental Paid (${order.rentDuration || '1 Week'}) · ${order.paymentMethod}`
        : order.gateway === 'seller_qr'
        ? `Sold · Seller Confirmed QR Payment (${order.paymentMethod})`
        : `Sold · Verified Payment via ${order.paymentMethod}`,
    borrowStatus: order.actionType === 'Rent' ? 'Requested' : undefined,
    rentDuration: order.rentDuration,
    returnDate: order.rentReturnDate || (order.actionType === 'Rent' ? '2026-12-12' : undefined),
    handoverPhoto: resource?.images?.[0],
    note: order.rentMutualNote,
    date: new Date().toISOString().slice(0, 10),
    amount: order.amountInr,
  };

  order.transactionId = tx.id;
  if (campusState.transactions.some((t) => t.id === tx.id)) {
    campusState.transactions = campusState.transactions.map((t) => (t.id === tx.id ? tx : t));
  } else {
    campusState.transactions = [tx, ...campusState.transactions];
  }

  if (order.actionType === 'Purchase' && resource) {
    campusState.resources = campusState.resources.map((r) => {
      if (r.id !== resource.id) return r;
      const nextQty = Math.max(0, r.quantity - 1);
      return {
        ...r,
        quantity: nextQty,
        status: nextQty === 0 ? 'Sold' : r.status,
      };
    });
  }

  if (order.negotiationId) {
    campusState.negotiations = campusState.negotiations.map((n) => {
      if (n.id !== order.negotiationId) return n;
      const entry: NegotiationHistoryEntry = {
        id: `nh-${Date.now()}`,
        actorRole: 'buyer',
        actorName: order.buyerName,
        action: 'Purchased',
        price: order.amountInr,
        message: `Paid ₹${order.amountInr} via ${order.paymentMethod} (${gatewayPaymentId})`,
        timestamp: nowStamp(),
      };
      return {
        ...n,
        purchasedTxId: tx.id,
        history: [...(n.history || []), entry],
      };
    });
  }

  awardGreenPoints(order.buyerEmail, 25);
  awardGreenPoints(order.sellerEmail, 25);

  pushNotification(
    `"${order.resourceName}" purchased by ${order.buyerName} for ₹${order.amountInr} (${order.paymentMethod}, verified ${gatewayPaymentId}).`,
    order.sellerEmail
  );
  pushNotification(
    `Payment verified for "${order.resourceName}" (₹${order.amountInr} via ${order.paymentMethod}). +25 Green Points!`,
    order.buyerEmail
  );

  persistState();
  return { order, tx };
}

function parseCliArgs(argv: string[]): { port?: number; host?: string } {
  let port: number | undefined;
  let host: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n > 0) port = n;
      i++;
    } else if (arg.startsWith('--port=')) {
      const n = Number(arg.slice('--port='.length));
      if (Number.isFinite(n) && n > 0) port = n;
    } else if ((arg === '--host' || arg === '-H') && argv[i + 1]) {
      host = argv[i + 1];
      i++;
    } else if (arg.startsWith('--host=')) {
      host = arg.slice('--host='.length);
    }
  }
  return { port, host };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  const server = http.createServer(app);

  // Preserve rawBody for Razorpay webhook HMAC verification
  app.use(
    express.json({
      limit: '16mb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = buf;
      },
    })
  );

  // WebSocket server on HTTP server (/ws) for real-time multi-user sync
  const wss = new WebSocketServer({ server, path: '/ws' });
  const wsClients = new Map<WebSocket, { email?: string; role?: 'student' | 'admin' }>();

  wss.on('error', (err) => {
    console.warn('[RE:SOURCE] WebSocket server error:', err.message);
  });

  function broadcastUpdate(topic: string, targetEmails?: string[]) {
    const metrics = getPublicMetrics();
    const targets = targetEmails ? new Set(targetEmails.map((e) => e.trim().toLowerCase())) : null;
    const payload = JSON.stringify({ type: 'state:changed', topic, metrics, ts: Date.now() });

    for (const [client, meta] of wsClients.entries()) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (targets && meta.role !== 'admin') {
        if (!meta.email || !targets.has(meta.email.toLowerCase())) continue;
      }
      try {
        client.send(payload);
      } catch {
        // Ignore broken client socket during broadcast
      }
    }
  }

  wss.on('connection', (ws, req) => {
    ws.on('error', (err) => {
      console.warn('[RE:SOURCE] WebSocket client socket error:', err.message);
      wsClients.delete(ws);
    });

    const cookies = parseCookies(req.headers.cookie);
    let clientMeta: { email?: string; role?: 'student' | 'admin' } = {};
    if (cookies[SESSION_COOKIE_NAME]) {
      const tokenHash = sha256Hex(cookies[SESSION_COOKIE_NAME]);
      const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
      if (sess) {
        clientMeta = { email: sess.email, role: sess.role };
      }
    }
    wsClients.set(ws, clientMeta);

    try {
      ws.send(JSON.stringify({ type: 'connected', metrics: getPublicMetrics(), ts: Date.now() }));
    } catch {
      // Ignore immediate close during handshake
    }

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; token?: string };
        if (msg.type === 'auth' && msg.token) {
          const tokenHash = sha256Hex(msg.token);
          const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
          if (sess) {
            wsClients.set(ws, { email: sess.email, role: sess.role });
          }
        }
      } catch {
        // Ignore malformed WS message
      }
    });

    ws.on('close', () => {
      wsClients.delete(ws);
    });
  });

  // Periodically expire idle sessions (10 min timeout) and notify clients live
  setInterval(() => {
    if (pruneExpiredSessions()) {
      broadcastUpdate('metrics');
    }
  }, 30000);

  // --- Public Aggregate Metrics (No PII) ---
  app.get('/api/health', (_req, res) => {
    const metrics = getPublicMetrics();
    res.json({
      ok: true,
      members: metrics.activeLoggedInUsers,
      registered: metrics.totalRegisteredUsers,
      creators: ALL_CREATORS.length,
    });
  });

  app.get('/api/public-metrics', (_req, res) => {
    res.json({ ok: true, metrics: getPublicMetrics() });
  });

  // --- Session & Auth Routes ---
  app.get('/api/auth/session', (req: AuthedRequest, res) => {
    try {
      const resolved = resolveAuthSession(req);
      if (!resolved) {
        clearSessionCookie(req, res);
        return res.json({
          ok: true,
          authenticated: false,
          user: null,
          metrics: getPublicMetrics(),
        });
      }
      resolved.session.lastActiveAt = Date.now();
      resolved.session.expiresAt = Date.now() + SESSION_TTL_MS;
      setSessionCookie(req, res, extractToken(req) || '');
      persistState();
      return res.json({
        ok: true,
        authenticated: true,
        user: resolved.user,
        token: extractToken(req),
        metrics: getPublicMetrics(),
        state: buildScopedStateForUser(resolved.user),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to check session.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/heartbeat', requireAuth, (req: AuthedRequest, res) => {
    if (req.authSession) {
      req.authSession.lastActiveAt = Date.now();
      req.authSession.expiresAt = Date.now() + SESSION_TTL_MS;
      persistState();
    }
    res.json({ ok: true, metrics: getPublicMetrics() });
  });

  app.post('/api/auth/register', (req, res) => {
    try {
      const form = req.body || {};
      const email = String(form.email || '');
      if (!isPsgCollegeEmail(email)) {
        return res.status(400).json({
          ok: false,
          error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
        });
      }

      const cleanEmail = email.trim().toLowerCase();
      if (campusState.registeredAccounts.some((acc) => acc.email.toLowerCase() === cleanEmail)) {
        return res.status(409).json({
          ok: false,
          error: 'This PSG iTech email is already registered. Please Sign In or use Forgot Password.',
        });
      }

      const password = String(form.password || '');
      if (password.length < 6) {
        return res.status(400).json({ ok: false, error: 'Password must be at least 6 characters long.' });
      }

      const phone = String(form.phone || '').trim();
      const whatsapp = String(form.whatsapp || '').trim() || phone;
      if (!phone) {
        return res.status(400).json({ ok: false, error: 'Phone number is required for campus handovers.' });
      }

      const creator = getCreatorByEmail(cleanEmail);
      const mainCreator = isMainCreatorEmail(cleanEmail);

      const newAcc: RegisteredAccount = {
        id: creator ? `creator-${cleanEmail.split('@')[0]}` : `stu-${Date.now()}`,
        name: String(form.name || '').trim() || creator?.name || cleanEmail.split('@')[0],
        email: cleanEmail,
        regNo: String(form.regNo || '').trim().toUpperCase() || cleanEmail.split('@')[0].toUpperCase(),
        passwordHash: hashPassword(password),
        phone,
        whatsapp,
        department: form.department || 'CSE',
        academicYear: form.academicYear || '2nd Year',
        semester: form.semester || 'Sem 4',
        role: mainCreator ? 'admin' : 'student',
        verified: true,
        greenPoints: 100,
        bio: creator
          ? `${creator.role} of RE:SOURCE · ${COLLEGE_INFO.shortName}`
          : `Verified ${COLLEGE_INFO.shortName} member.`,
        createdAt: new Date().toISOString().slice(0, 10),
      };

      const sessionUser = toSessionUser(newAcc);
      const rawToken = crypto.randomBytes(32).toString('hex');
      const deviceLabel = extractDeviceLabel(req);
      const sessionRecord: StoredSession = {
        sessionId: `sess-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        tokenHash: sha256Hex(rawToken),
        userId: sessionUser.id,
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        role: sessionUser.role,
        loginAt: nowStamp(),
        lastActiveAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
        deviceLabel,
      };

      campusState.registeredAccounts = [newAcc, ...campusState.registeredAccounts];
      campusState.sessions = [sessionRecord, ...campusState.sessions];
      campusState.loginEvents = [
        {
          id: `evt-${Date.now()}`,
          email: cleanEmail,
          name: sessionUser.name,
          department: sessionUser.department,
          event: 'register' as const,
          timestamp: nowStamp(),
          deviceLabel,
        },
        ...campusState.loginEvents,
      ].slice(0, 400);
      upsertVisitLog(sessionUser);
      persistState();

      setSessionCookie(req, res, rawToken);
      broadcastUpdate('metrics');

      return res.json({
        ok: true,
        token: rawToken,
        user: sessionUser,
        state: buildScopedStateForUser(sessionUser),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Registration failed due to server error.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const email = String(req.body?.email || '');
      const password = String(req.body?.password || '');

      if (!isPsgCollegeEmail(email)) {
        return res.status(400).json({
          ok: false,
          error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
        });
      }

      const cleanEmail = email.trim().toLowerCase();
      const account = campusState.registeredAccounts.find((acc) => acc.email.toLowerCase() === cleanEmail);
      if (!account) {
        return res.status(404).json({
          ok: false,
          error: 'No account found with this PSG iTech email. Please click "Set Password / Register" first.',
        });
      }

      const valid = verifyPassword(password, account.passwordHash);
      if (!valid) {
        return res.status(401).json({
          ok: false,
          error: 'Incorrect password. Please check your password or use "Forgot Password".',
        });
      }

      const sessionUser = toSessionUser(account);
      const rawToken = crypto.randomBytes(32).toString('hex');
      const deviceLabel = extractDeviceLabel(req);
      const sessionRecord: StoredSession = {
        sessionId: `sess-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        tokenHash: sha256Hex(rawToken),
        userId: sessionUser.id,
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        role: sessionUser.role,
        loginAt: nowStamp(),
        lastActiveAt: Date.now(),
        expiresAt: Date.now() + SESSION_TTL_MS,
        deviceLabel,
      };

      campusState.sessions = [sessionRecord, ...campusState.sessions];
      campusState.loginEvents = [
        {
          id: `evt-${Date.now()}`,
          email: cleanEmail,
          name: sessionUser.name,
          department: sessionUser.department,
          event: 'login' as const,
          timestamp: nowStamp(),
          deviceLabel,
        },
        ...campusState.loginEvents,
      ].slice(0, 400);
      upsertVisitLog(sessionUser);
      persistState();

      setSessionCookie(req, res, rawToken);
      broadcastUpdate('metrics');

      return res.json({
        ok: true,
        token: rawToken,
        user: sessionUser,
        state: buildScopedStateForUser(sessionUser),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed due to server error.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/logout', (req: AuthedRequest, res) => {
    const token = extractToken(req);
    if (token) {
      const tokenHash = sha256Hex(token);
      const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
      campusState.sessions = campusState.sessions.filter((s) => !safeTimingEqualHex(s.tokenHash, tokenHash));
      if (sess) {
        campusState.loginEvents = [
          {
            id: `evt-${Date.now()}`,
            email: sess.email,
            name: sess.name,
            department: sess.department,
            event: 'logout' as const,
            timestamp: nowStamp(),
            deviceLabel: sess.deviceLabel,
          },
          ...campusState.loginEvents,
        ].slice(0, 400);
      }
      persistState();
      broadcastUpdate('metrics');
    }
    clearSessionCookie(req, res);
    res.json({ ok: true, metrics: getPublicMetrics() });
  });

  app.post('/api/auth/request-reset', (req, res) => {
    try {
      const email = String(req.body?.email || '');
      if (!isPsgCollegeEmail(email)) {
        return res.status(400).json({
          ok: false,
          error: `Please enter a valid ${COLLEGE_INFO.allowedEmailDomain} email address.`,
        });
      }
      const cleanEmail = email.trim().toLowerCase();
      const exists = campusState.registeredAccounts.some((acc) => acc.email.toLowerCase() === cleanEmail);
      if (!exists) {
        return res.status(404).json({
          ok: false,
          error: 'No registered account found for this PSG iTech email. Create an account first.',
        });
      }
      const code = String(crypto.randomInt(100000, 1000000));
      campusState.passwordResets[cleanEmail] = {
        codeHash: sha256Hex(code),
        expiresAt: Date.now() + 10 * 60 * 1000,
        attempts: 0,
      };
      persistState();
      return res.json({ ok: true, code });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to issue reset code.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/reset-password', (req, res) => {
    try {
      const email = String(req.body?.email || '');
      const code = String(req.body?.code || '').trim();
      const newPassword = String(req.body?.newPassword || '');
      if (!isPsgCollegeEmail(email)) {
        return res.status(400).json({ ok: false, error: 'Invalid PSG iTech email.' });
      }
      if (!code) {
        return res.status(400).json({ ok: false, error: 'Verification code is required.' });
      }
      if (newPassword.length < 6) {
        return res.status(400).json({ ok: false, error: 'New password must be at least 6 characters long.' });
      }

      const cleanEmail = email.trim().toLowerCase();
      const resetRec = campusState.passwordResets[cleanEmail];
      if (!resetRec || Date.now() > resetRec.expiresAt) {
        delete campusState.passwordResets[cleanEmail];
        persistState();
        return res.status(400).json({ ok: false, error: 'Verification code expired or not requested. Request a new code.' });
      }
      if (resetRec.attempts >= 5) {
        return res.status(429).json({ ok: false, error: 'Too many invalid code attempts. Request a new code.' });
      }

      if (!safeTimingEqualHex(resetRec.codeHash, sha256Hex(code))) {
        resetRec.attempts += 1;
        persistState();
        return res.status(400).json({ ok: false, error: 'Invalid 6-digit verification code.' });
      }

      const idx = campusState.registeredAccounts.findIndex((acc) => acc.email.toLowerCase() === cleanEmail);
      if (idx < 0) {
        return res.status(404).json({ ok: false, error: 'Account not found.' });
      }

      campusState.registeredAccounts[idx] = {
        ...campusState.registeredAccounts[idx],
        passwordHash: hashPassword(newPassword),
      };
      delete campusState.passwordResets[cleanEmail];
      campusState.sessions = campusState.sessions.filter((s) => s.email.toLowerCase() !== cleanEmail);
      persistState();
      broadcastUpdate('metrics');
      return res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reset password.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/update-account', requireAuth, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetEmail = String(req.body?.targetEmail || '').trim().toLowerCase();
    const updates = (req.body?.updates || {}) as Partial<RegisteredAccount>;

    if (!targetEmail) {
      return res.status(400).json({ ok: false, error: 'Missing target email.' });
    }

    const actorIsMain = isMainCreatorEmail(actor.email);
    const isSelf = actor.email.toLowerCase() === targetEmail;
    if (!actorIsMain && !isSelf) {
      return res.status(403).json({ ok: false, error: 'Forbidden' });
    }

    if (updates.password && updates.password.trim().length > 0 && updates.password.trim().length < 6) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 6 characters long.' });
    }

    campusState.registeredAccounts = campusState.registeredAccounts.map((acc) => {
      if (acc.email.toLowerCase() !== targetEmail) return acc;
      return {
        ...acc,
        ...(updates.name !== undefined ? { name: String(updates.name).trim() || acc.name } : {}),
        ...(updates.regNo !== undefined ? { regNo: String(updates.regNo).trim().toUpperCase() } : {}),
        ...(updates.department !== undefined ? { department: updates.department } : {}),
        ...(updates.academicYear !== undefined ? { academicYear: updates.academicYear } : {}),
        ...(updates.semester !== undefined ? { semester: updates.semester } : {}),
        ...(updates.phone !== undefined ? { phone: String(updates.phone).trim() } : {}),
        ...(updates.whatsapp !== undefined ? { whatsapp: String(updates.whatsapp).trim() } : {}),
        ...(updates.bio !== undefined ? { bio: String(updates.bio).trim() } : {}),
        ...(actorIsMain && updates.greenPoints !== undefined
          ? { greenPoints: Math.max(0, Number(updates.greenPoints) || 0) }
          : {}),
        ...(actorIsMain && updates.verified !== undefined ? { verified: Boolean(updates.verified) } : {}),
        ...(updates.password && updates.password.trim().length >= 6
          ? { passwordHash: hashPassword(updates.password.trim()) }
          : {}),
      };
    });

    campusState.visitLogs = campusState.visitLogs.map((v) => {
      if (v.email.toLowerCase() !== targetEmail) return v;
      return {
        ...v,
        ...(updates.name !== undefined ? { name: String(updates.name).trim() || v.name } : {}),
        ...(updates.department !== undefined ? { department: updates.department } : {}),
        ...(updates.phone !== undefined ? { phone: String(updates.phone).trim() } : {}),
        ...(updates.whatsapp !== undefined ? { whatsapp: String(updates.whatsapp).trim() } : {}),
      };
    });

    persistState();
    broadcastUpdate('account');
    const updatedAcc = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === targetEmail);
    return res.json({
      ok: true,
      updatedUser: isSelf && updatedAcc ? toSessionUser(updatedAcc) : undefined,
      state: buildScopedStateForUser(actor),
    });
  });

  // --- Authenticated Scoped State ---
  app.get('/api/campus-state', requireAuth, (req: AuthedRequest, res) => {
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  // --- Admin-Only Live Login Analytics & Controls ---
  app.get('/api/admin/analytics', requireAdmin, (_req: AuthedRequest, res) => {
    const metrics = getPublicMetrics();
    return res.json({
      ok: true,
      metrics,
      registeredAccounts: campusState.registeredAccounts.map(sanitizeAccount),
      activeSessions: campusState.sessions.map(({ tokenHash: _th, ...rest }) => rest),
      visitLogs: campusState.visitLogs,
      loginEvents: campusState.loginEvents.slice(0, 150),
      searchLogs: campusState.searchLogs,
      transactions: campusState.transactions,
      reports: campusState.reports,
    });
  });

  // --- Resources CRUD (Atomic, Shared DB, No Arbitrary Price Limits) ---
  app.post('/api/resources', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const form = req.body || {};
    const name = String(form.name || '').trim();
    const description = String(form.description || '').trim();
    const category = String(form.category || campusState.categories[0]);
    const action = form.action as ResourceItem['action'];

    if (!name || !description) {
      return res.status(400).json({ ok: false, error: 'Resource name and description are required.' });
    }
    if (!['Sell', 'Rent', 'Donate', 'Borrow', 'Exchange'].includes(action)) {
      return res.status(400).json({ ok: false, error: 'Invalid resource action mode.' });
    }

    const originalPriceNum = form.originalPrice === undefined || form.originalPrice === '' ? 0 : Number(form.originalPrice);
    if (!Number.isFinite(originalPriceNum) || originalPriceNum < 0) {
      return res.status(400).json({ ok: false, error: 'Original MRP must be a valid non-negative number.' });
    }

    const rawPriceNum = action === 'Sell' || action === 'Rent' ? Number(form.price) : 0;
    if ((action === 'Sell' || action === 'Rent') && (!Number.isFinite(rawPriceNum) || rawPriceNum <= 0)) {
      return res.status(400).json({ ok: false, error: 'Please enter a valid price greater than ₹0.' });
    }

    const qtyNum = Math.floor(Number(form.quantity ?? 1));
    if (!Number.isFinite(qtyNum) || qtyNum < 1) {
      return res.status(400).json({ ok: false, error: 'Quantity must be at least 1.' });
    }

    const sellerPhone = String(form.sellerPhone ?? user.phone ?? '').trim();
    const sellerWhatsapp = String(form.sellerWhatsapp ?? user.whatsapp ?? sellerPhone).trim();
    if (!sellerPhone || !sellerWhatsapp) {
      return res.status(400).json({ ok: false, error: 'Phone and WhatsApp numbers are required so buyers can contact you.' });
    }

    // Update user contact info if changed
    if (sellerPhone !== user.phone || sellerWhatsapp !== user.whatsapp) {
      campusState.registeredAccounts = campusState.registeredAccounts.map((a) =>
        a.email.toLowerCase() === user.email.toLowerCase()
          ? { ...a, phone: sellerPhone, whatsapp: sellerWhatsapp }
          : a
      );
    }

    const qrCheck = sanitizeSafeImageDataUrl(form.sellerPaymentQr);
    if (qrCheck.ok === false) {
      return res.status(400).json({ ok: false, error: `Payment QR image error: ${qrCheck.error}` });
    }
    const cleanQrImage = qrCheck.value ? qrCheck.value : undefined;

    // Also save QR onto seller's profile payoutAccount if provided and not yet configured
    if (cleanQrImage) {
      campusState.registeredAccounts = campusState.registeredAccounts.map((a) => {
        if (a.email.toLowerCase() !== user.email.toLowerCase()) return a;
        const existingPayout = a.payoutAccount;
        return {
          ...a,
          payoutAccount: {
            legalName: existingPayout?.legalName || user.name,
            bankAccountLast4: existingPayout?.bankAccountLast4,
            ifscCode: existingPayout?.ifscCode,
            upiVpa: existingPayout?.upiVpa,
            razorpayAccountId: existingPayout?.razorpayAccountId,
            paymentQrImage: cleanQrImage,
            qrUpdatedAt: nowStamp(),
            status: existingPayout?.status || 'not_connected',
            routeVerified: Boolean(existingPayout?.routeVerified),
            lastCheckedAt: nowStamp(),
            statusNote: existingPayout?.statusNote || 'Seller Payment QR Code saved for direct UPI scan & pay.',
          },
        };
      });
    }

    const newItem: ResourceItem = {
      id: `res-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      name,
      description,
      category,
      images: Array.isArray(form.images) && form.images.length > 0 ? form.images.slice(0, 6) : [],
      videos: Array.isArray(form.videos) ? form.videos.slice(0, 3) : [],
      originalPrice: Math.round(originalPriceNum),
      price: Math.round(rawPriceNum),
      negotiable: form.negotiable !== undefined ? Boolean(form.negotiable) : true,
      rentPeriodUnit: action === 'Rent' ? (form.rentPeriodUnit === 'month' ? 'month' : 'week') : undefined,
      rentMaxDuration: action === 'Rent' ? String(form.rentMaxDuration || 'Up to 1 Semester') : undefined,
      damageFineAmount:
        action === 'Rent' ? Math.max(0, Math.round(Number(form.damageFineAmount) || 0)) : undefined,
      damageFinePolicy:
        action === 'Rent'
          ? String(form.damageFinePolicy || '').trim() ||
            'If the rented resource is damaged, the buyer must pay the damage fine to the seller.'
          : undefined,
      deposit: action === 'Borrow' || action === 'Rent' ? Math.max(0, Math.round(Number(form.deposit) || 0)) : 0,
      borrowDuration: action === 'Borrow' ? String(form.borrowDuration || '14 Days') : '',
      borrowConditions:
        action === 'Borrow' || action === 'Rent'
          ? String(form.borrowConditions || 'Return clean and working on PSG iTech campus.')
          : '',
      availabilityWindow:
        action === 'Borrow' || action === 'Rent' ? String(form.availabilityWindow || 'Available Immediately') : '',
      exchangeFor: action === 'Exchange' ? String(form.exchangeFor || 'Open to cross-dept swaps') : '',
      condition: form.condition || 'Good',
      department: form.department || user.department,
      academicYear: form.academicYear || user.academicYear,
      semester: form.semester || user.semester,
      quantity: qtyNum,
      action,
      sellerId: user.id,
      sellerName: user.name,
      sellerEmail: user.email,
      sellerPhone,
      sellerWhatsapp,
      sellerPaymentQr: cleanQrImage,
      sellerRating: 5.0,
      verified: true,
      status: 'Available',
      views: 1,
      createdAt: new Date().toISOString().slice(0, 10),
      tags: name.toLowerCase().split(/\s+/).slice(0, 5),
    };

    campusState.resources = [newItem, ...campusState.resources];
    const pts = action === 'Donate' ? 100 : 50;
    awardGreenPoints(user.email, pts);
    pushNotification(`Published "${newItem.name}" (${newItem.action}). Earned +${pts} Green Points.`, user.email);
    persistState();
    broadcastUpdate('resources');

    return res.json({ ok: true, resource: newItem, state: buildScopedStateForUser(user) });
  });

  app.patch('/api/resources/:id', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const targetId = req.params.id;
    const existing = campusState.resources.find((r) => r.id === targetId);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Resource not found.' });
    }

    const isOwner =
      existing.sellerId === user.id ||
      (Boolean(existing.sellerEmail) && existing.sellerEmail!.toLowerCase() === user.email.toLowerCase());
    const isAdmin = isMainCreatorEmail(user.email);
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ ok: false, error: 'Only the seller or Main Creator can modify this listing.' });
    }

    const updates = req.body || {};
    const qrCheck = sanitizeSafeImageDataUrl(updates.sellerPaymentQr);
    if (qrCheck.ok === false) {
      return res.status(400).json({ ok: false, error: `Payment QR image error: ${qrCheck.error}` });
    }

    const nextAction = (updates.action || existing.action) as ResourceItem['action'];

    let nextPrice = existing.price;
    if (updates.price !== undefined) {
      const p = nextAction === 'Sell' || nextAction === 'Rent' ? Number(updates.price) : 0;
      if ((nextAction === 'Sell' || nextAction === 'Rent') && (!Number.isFinite(p) || p <= 0)) {
        return res.status(400).json({ ok: false, error: 'Price must be a valid positive number.' });
      }
      nextPrice = Math.round(p);
    }

    let nextOriginalPrice = existing.originalPrice;
    if (updates.originalPrice !== undefined) {
      const op = Number(updates.originalPrice);
      if (!Number.isFinite(op) || op < 0) {
        return res.status(400).json({ ok: false, error: 'Original MRP must be a non-negative number.' });
      }
      nextOriginalPrice = Math.round(op);
    }

    let nextQuantity = existing.quantity;
    if (updates.quantity !== undefined) {
      const q = Math.floor(Number(updates.quantity));
      if (!Number.isFinite(q) || q < 0) {
        return res.status(400).json({ ok: false, error: 'Quantity cannot be negative.' });
      }
      nextQuantity = q;
    }

    if (updates.status === 'Sold') nextQuantity = 0;
    if (updates.status === 'Available' && nextQuantity === 0) nextQuantity = 1;

    const updatedItem: ResourceItem = {
      ...existing,
      ...(updates.name !== undefined ? { name: String(updates.name).trim() || existing.name } : {}),
      ...(updates.description !== undefined ? { description: String(updates.description).trim() } : {}),
      ...(updates.category !== undefined ? { category: String(updates.category) } : {}),
      ...(Array.isArray(updates.images) && updates.images.length > 0 ? { images: updates.images.slice(0, 6) } : {}),
      ...(Array.isArray(updates.videos) ? { videos: updates.videos.slice(0, 3) } : {}),
      ...(updates.sellerPaymentQr !== undefined ? { sellerPaymentQr: qrCheck.value || undefined } : {}),
      originalPrice: nextOriginalPrice,
      price: nextPrice,
      ...(updates.negotiable !== undefined ? { negotiable: Boolean(updates.negotiable) } : {}),
      ...(updates.condition !== undefined ? { condition: updates.condition } : {}),
      ...(updates.department !== undefined ? { department: updates.department } : {}),
      ...(updates.academicYear !== undefined ? { academicYear: updates.academicYear } : {}),
      ...(updates.semester !== undefined ? { semester: updates.semester } : {}),
      ...(updates.status !== undefined ? { status: updates.status } : {}),
      ...(updates.sellerPhone !== undefined ? { sellerPhone: String(updates.sellerPhone).trim() } : {}),
      ...(updates.sellerWhatsapp !== undefined ? { sellerWhatsapp: String(updates.sellerWhatsapp).trim() } : {}),
      ...(updates.rentPeriodUnit !== undefined ? { rentPeriodUnit: updates.rentPeriodUnit } : {}),
      ...(updates.rentMaxDuration !== undefined ? { rentMaxDuration: updates.rentMaxDuration } : {}),
      ...(updates.damageFineAmount !== undefined
        ? { damageFineAmount: Math.max(0, Math.round(Number(updates.damageFineAmount) || 0)) }
        : {}),
      ...(updates.damageFinePolicy !== undefined ? { damageFinePolicy: updates.damageFinePolicy } : {}),
      ...(updates.deposit !== undefined ? { deposit: Math.max(0, Math.round(Number(updates.deposit) || 0)) } : {}),
      ...(updates.borrowDuration !== undefined ? { borrowDuration: updates.borrowDuration } : {}),
      ...(updates.borrowConditions !== undefined ? { borrowConditions: updates.borrowConditions } : {}),
      ...(updates.exchangeFor !== undefined ? { exchangeFor: updates.exchangeFor } : {}),
      action: nextAction,
      quantity: nextQuantity,
    };

    campusState.resources = campusState.resources.map((r) => (r.id === targetId ? updatedItem : r));
    persistState();
    broadcastUpdate('resources');

    return res.json({ ok: true, resource: updatedItem, state: buildScopedStateForUser(user) });
  });

  app.delete('/api/resources/:id', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const targetId = req.params.id;
    const existing = campusState.resources.find((r) => r.id === targetId);
    if (!existing) {
      return res.status(404).json({ ok: false, error: 'Resource not found.' });
    }
    const isOwner =
      existing.sellerId === user.id ||
      (Boolean(existing.sellerEmail) && existing.sellerEmail!.toLowerCase() === user.email.toLowerCase());
    if (!isOwner && !isMainCreatorEmail(user.email)) {
      return res.status(403).json({ ok: false, error: 'Only the seller or Main Creator can delete this listing.' });
    }
    campusState.resources = campusState.resources.filter((r) => r.id !== targetId);
    persistState();
    broadcastUpdate('resources');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/resources/:id/view', requireAuth, (req: AuthedRequest, res) => {
    const targetId = req.params.id;
    campusState.resources = campusState.resources.map((r) =>
      r.id === targetId ? { ...r, views: r.views + 1 } : r
    );
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/resources/:id/reviews', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const targetId = req.params.id;
    const rating = Math.max(1, Math.min(5, Math.round(Number(req.body?.rating) || 5)));
    const text = String(req.body?.text || '').trim();
    if (!text) {
      return res.status(400).json({ ok: false, error: 'Review text is required.' });
    }
    campusState.resources = campusState.resources.map((r) => {
      if (r.id !== targetId) return r;
      const nextReviews = [
        ...(r.reviews || []),
        {
          id: `rev-${Date.now()}`,
          author: user.name,
          department: user.department,
          rating,
          text,
          date: new Date().toISOString().slice(0, 10),
        },
      ];
      const avg = Number((nextReviews.reduce((s, x) => s + x.rating, 0) / nextReviews.length).toFixed(1));
      return { ...r, sellerRating: avg, reviews: nextReviews };
    });
    persistState();
    broadcastUpdate('resources');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  // --- Negotiation Endpoints (Private to Buyer & Seller, Multi-Round) ---
  app.post('/api/negotiations', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const resourceId = String(req.body?.resourceId || '');
    const offeredPrice = Number(req.body?.offeredPrice);
    const message = String(req.body?.message || '').trim();
    const buyerPhone = String(req.body?.buyerPhone ?? user.phone ?? '').trim();
    const buyerWhatsapp = String(req.body?.buyerWhatsapp ?? user.whatsapp ?? buyerPhone).trim();

    if (!Number.isFinite(offeredPrice) || offeredPrice <= 0) {
      return res.status(400).json({ ok: false, error: 'Proposed price must be a valid positive number in ₹.' });
    }
    if (!buyerPhone || !buyerWhatsapp) {
      return res.status(400).json({ ok: false, error: 'Phone and WhatsApp numbers are required for negotiation.' });
    }

    const resource = campusState.resources.find((r) => r.id === resourceId);
    if (!resource) {
      return res.status(404).json({ ok: false, error: 'Resource not found.' });
    }
    if (resource.status === 'Sold' || resource.quantity <= 0) {
      return res.status(400).json({ ok: false, error: 'This resource is already sold out.' });
    }
    if (
      resource.sellerId === user.id ||
      (resource.sellerEmail && resource.sellerEmail.toLowerCase() === user.email.toLowerCase())
    ) {
      return res.status(400).json({ ok: false, error: 'You cannot negotiate on your own listing.' });
    }

    const initialMsg =
      message || `Proposed ₹${Math.round(offeredPrice)} for "${resource.name}". Let's discuss!`;
    const initialEntry: NegotiationHistoryEntry = {
      id: `nh-${Date.now()}`,
      actorRole: 'buyer',
      actorName: user.name,
      action: 'Offer',
      price: Math.round(offeredPrice),
      message: initialMsg,
      timestamp: nowStamp(),
    };

    const neg: NegotiationOffer = {
      id: `neg-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      resourceId: resource.id,
      resourceName: resource.name,
      listedPrice: resource.price,
      offeredPrice: Math.round(offeredPrice),
      buyerId: user.id,
      buyerName: user.name,
      buyerEmail: user.email,
      buyerPhone,
      buyerWhatsapp,
      buyerDept: user.department,
      sellerId: resource.sellerId,
      sellerName: resource.sellerName,
      sellerEmail: resource.sellerEmail,
      sellerPhone: resource.sellerPhone,
      sellerWhatsapp: resource.sellerWhatsapp,
      sellerDept: resource.department,
      message: initialMsg,
      status: 'Pending',
      lastActorRole: 'buyer',
      history: [initialEntry],
      date: new Date().toISOString().slice(0, 10),
    };

    campusState.negotiations = [neg, ...campusState.negotiations];
    pushNotification(
      `New negotiation offer of ₹${neg.offeredPrice} from ${user.name} (${user.department}) for "${resource.name}".`,
      resource.sellerEmail
    );
    pushNotification(
      `Sent negotiation offer of ₹${neg.offeredPrice} to ${resource.sellerName} for "${resource.name}".`,
      user.email
    );
    persistState();
    broadcastUpdate('negotiations', [user.email, resource.sellerEmail || '']);

    return res.json({ ok: true, negotiation: neg, state: buildScopedStateForUser(user) });
  });

  app.post('/api/negotiations/:id/respond', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const negId = req.params.id;
    const neg = campusState.negotiations.find((n) => n.id === negId);
    if (!neg) {
      return res.status(404).json({ ok: false, error: 'Negotiation not found.' });
    }

    const uEmail = user.email.trim().toLowerCase();
    const isBuyer = neg.buyerId === user.id || neg.buyerEmail?.toLowerCase() === uEmail;
    const isSeller = neg.sellerId === user.id || neg.sellerEmail?.toLowerCase() === uEmail;

    if (!isBuyer && !isSeller) {
      return res.status(403).json({ ok: false, error: 'Only the buyer and seller can respond to this negotiation.' });
    }
    if (neg.purchasedTxId) {
      return res.status(400).json({ ok: false, error: 'This negotiated deal has already been purchased.' });
    }

    const action = req.body?.status as NegotiationOffer['status'];
    const rawCounter = req.body?.counterPrice !== undefined ? Number(req.body.counterPrice) : undefined;
    const note = String(req.body?.message || '').trim();

    if (!['Accepted', 'Countered', 'Declined'].includes(action)) {
      return res.status(400).json({ ok: false, error: 'Invalid negotiation response action.' });
    }

    const actorRole: 'buyer' | 'seller' = isSeller ? 'seller' : 'buyer';
    let nextStatus: NegotiationOffer['status'] = action;
    let nextOfferedPrice = neg.offeredPrice;
    let nextCounterPrice = neg.counterPrice;
    let nextAgreedPrice = neg.agreedPrice;
    let historyAction: NegotiationHistoryEntry['action'] =
      action === 'Accepted' ? 'Accepted' : action === 'Declined' ? 'Declined' : 'Counter';
    let entryPrice: number | undefined;

    if (action === 'Accepted') {
      // Seller accepts buyer's offeredPrice, or Buyer accepts seller's counterPrice
      const agreed = isBuyer && neg.status === 'Countered' && neg.counterPrice ? neg.counterPrice : neg.offeredPrice;
      nextAgreedPrice = agreed;
      entryPrice = agreed;
    } else if (action === 'Countered') {
      if (rawCounter === undefined || !Number.isFinite(rawCounter) || rawCounter <= 0) {
        return res.status(400).json({ ok: false, error: 'Please enter a valid positive counter-offer price in ₹.' });
      }
      const rounded = Math.round(rawCounter);
      entryPrice = rounded;
      if (isSeller) {
        nextStatus = 'Countered';
        nextCounterPrice = rounded;
      } else {
        // Buyer responds to seller counter-offer with a new proposed price
        nextStatus = 'Pending';
        nextOfferedPrice = rounded;
      }
    }

    const entry: NegotiationHistoryEntry = {
      id: `nh-${Date.now()}`,
      actorRole,
      actorName: user.name,
      action: historyAction,
      price: entryPrice,
      message: note || undefined,
      timestamp: nowStamp(),
    };

    const updated: NegotiationOffer = {
      ...neg,
      status: nextStatus,
      offeredPrice: nextOfferedPrice,
      counterPrice: nextCounterPrice,
      agreedPrice: nextAgreedPrice,
      lastActorRole: actorRole,
      history: [...(neg.history || []), entry],
    };

    campusState.negotiations = campusState.negotiations.map((n) => (n.id === negId ? updated : n));

    const counterpartEmail = isSeller ? neg.buyerEmail : neg.sellerEmail;
    if (nextStatus === 'Accepted') {
      pushNotification(
        `Offer accepted at ₹${nextAgreedPrice} for "${neg.resourceName}"! Buyer can now checkout at the agreed price.`,
        counterpartEmail
      );
    } else if (historyAction === 'Counter') {
      pushNotification(
        `${user.name} sent a counter-offer of ₹${entryPrice} for "${neg.resourceName}".`,
        counterpartEmail
      );
    } else if (nextStatus === 'Declined') {
      pushNotification(`${user.name} declined the negotiation for "${neg.resourceName}".`, counterpartEmail);
    }

    persistState();
    broadcastUpdate('negotiations', [neg.buyerEmail || '', neg.sellerEmail || '']);

    return res.json({ ok: true, negotiation: updated, state: buildScopedStateForUser(user) });
  });

  // --- Seller Payment QR Code & Payout Account Onboarding ---
  app.post('/api/seller/payment-qr', requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const body = req.body || {};
      const existingAcc = campusState.registeredAccounts.find(
        (a) => a.email.toLowerCase() === user.email.toLowerCase()
      );
      if (!existingAcc) {
        return res.status(404).json({ ok: false, error: 'Account not found.' });
      }

      const qrCheck = sanitizeSafeImageDataUrl(body.paymentQrImage);
      if (qrCheck.ok === false) {
        return res.status(400).json({ ok: false, error: qrCheck.error });
      }

      const upiVpa = body.upiVpa !== undefined ? String(body.upiVpa || '').trim() : existingAcc.payoutAccount?.upiVpa || '';
      if (upiVpa && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(upiVpa)) {
        return res.status(400).json({ ok: false, error: 'Enter a valid UPI ID (e.g. name@okaxis) or leave blank.' });
      }

      const clearQr = Boolean(body.clearQr);
      const nextQrImage = clearQr
        ? undefined
        : qrCheck.value !== undefined
        ? qrCheck.value || undefined
        : existingAcc.payoutAccount?.paymentQrImage;

      if (!clearQr && !nextQrImage && !upiVpa) {
        return res.status(400).json({
          ok: false,
          error: 'Please upload your Payment QR Code image or enter your UPI ID.',
        });
      }

      const prevPayout = existingAcc.payoutAccount;
      const legalName = String(body.legalName || prevPayout?.legalName || user.name).trim() || user.name;
      const payoutAccount: SellerPayoutAccount = {
        legalName,
        bankAccountLast4: prevPayout?.bankAccountLast4,
        ifscCode: prevPayout?.ifscCode,
        upiVpa: upiVpa || undefined,
        paymentQrImage: nextQrImage,
        qrUpdatedAt: nextQrImage ? nowStamp() : undefined,
        razorpayAccountId: prevPayout?.razorpayAccountId,
        status: prevPayout?.status || 'not_connected',
        routeVerified: Boolean(prevPayout?.routeVerified),
        lastCheckedAt: nowStamp(),
        statusNote: nextQrImage
          ? 'Seller Payment QR Code is active. Buyers can scan & pay directly via GPay, PhonePe, Paytm, or any UPI app.'
          : upiVpa
          ? `Seller UPI ID (${upiVpa}) active for direct scan & pay QR generation.`
          : 'Seller Payment QR removed.',
      };

      campusState.registeredAccounts = campusState.registeredAccounts.map((acc) =>
        acc.email.toLowerCase() === existingAcc.email.toLowerCase() ? { ...acc, payoutAccount } : acc
      );

      persistState();
      broadcastUpdate('resources');

      const updatedAcc = campusState.registeredAccounts.find(
        (a) => a.email.toLowerCase() === existingAcc.email.toLowerCase()
      )!;
      return res.json({
        ok: true,
        payoutAccount: maskPayoutAccount(payoutAccount),
        updatedUser: toSessionUser(updatedAcc),
        state: buildScopedStateForUser(toSessionUser(updatedAcc)),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save Payment QR Code.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/seller/payout-account', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const body = req.body || {};
      const legalName = String(body.legalName || user.name).trim();
      const rawAccountNumber = String(body.bankAccountNumber || '').replace(/\s+/g, '');
      const ifscCode = String(body.ifscCode || '').trim().toUpperCase();
      const upiVpa = String(body.upiVpa || '').trim();
      const suppliedAccountId = String(body.razorpayAccountId || '').trim();

      const existingAcc = campusState.registeredAccounts.find(
        (a) => a.email.toLowerCase() === user.email.toLowerCase()
      );
      if (!existingAcc) {
        return res.status(404).json({ ok: false, error: 'Account not found.' });
      }

      const qrCheck = sanitizeSafeImageDataUrl(body.paymentQrImage);
      if (qrCheck.ok === false) {
        return res.status(400).json({ ok: false, error: qrCheck.error });
      }

      if (legalName.length < 2) {
        return res.status(400).json({ ok: false, error: 'Account holder legal name is required.' });
      }

      const hasBankInput = Boolean(rawAccountNumber || ifscCode);
      if (hasBankInput && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode)) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a valid 11-character bank IFSC code (e.g. SBIN0001234).',
        });
      }

      let last4 = existingAcc.payoutAccount?.bankAccountLast4 || undefined;
      if (rawAccountNumber) {
        if (!/^[0-9]{9,18}$/.test(rawAccountNumber)) {
          return res.status(400).json({
            ok: false,
            error: 'Bank account number must be 9 to 18 digits.',
          });
        }
        last4 = rawAccountNumber.slice(-4);
      }

      if (upiVpa && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/.test(upiVpa)) {
        return res.status(400).json({ ok: false, error: 'Enter a valid UPI ID (e.g. name@okaxis) or leave blank.' });
      }
      if (suppliedAccountId && !/^acc_[A-Za-z0-9]+$/.test(suppliedAccountId)) {
        return res.status(400).json({
          ok: false,
          error: 'Razorpay Linked Account ID must start with "acc_".',
        });
      }

      const nextQrImage =
        qrCheck.value !== undefined ? qrCheck.value || undefined : existingAcc.payoutAccount?.paymentQrImage;

      if (!last4 && !nextQrImage && !upiVpa) {
        return res.status(400).json({
          ok: false,
          error: 'Please upload your Payment QR Code, enter a UPI ID, or provide your bank account details.',
        });
      }

      const cfg = getRazorpayConfig();
      let razorpayAccountId = suppliedAccountId || existingAcc.payoutAccount?.razorpayAccountId;
      let status: SellerPayoutStatus = existingAcc.payoutAccount?.status || 'not_connected';
      let routeVerified = Boolean(existingAcc.payoutAccount?.routeVerified);
      let statusNote = nextQrImage
        ? 'Seller Payment QR Code saved & active for direct buyer UPI scan & pay.'
        : 'Payment profile saved safely.';

      if (last4 && cfg.configured && cfg.routeEnabled) {
        status = 'pending_kyc';
        routeVerified = false;
        const authHeader = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');

        if (razorpayAccountId) {
          try {
            const checkRes = await fetch(
              `https://api.razorpay.com/v2/accounts/${encodeURIComponent(razorpayAccountId)}`,
              { headers: { Authorization: `Basic ${authHeader}` } }
            );
            const checkData = (await checkRes.json()) as {
              id?: string;
              status?: string;
              error?: { description?: string };
            };
            if (checkRes.ok && checkData.id) {
              status = mapRazorpayAccountStatus(checkData.status);
              routeVerified = status === 'activated';
              statusNote = routeVerified
                ? `Verified Razorpay Route Linked Account (${checkData.id}). Online buyer payments split directly to this seller.`
                : `Razorpay Route account ${checkData.id} status is "${checkData.status || 'created'}". Complete seller KYC in Razorpay Route Dashboard to enable direct transfers.`;
            } else {
              statusNote =
                checkData?.error?.description ||
                `Could not verify Razorpay account ${razorpayAccountId}. Ensure the Linked Account ID belongs to this merchant.`;
            }
          } catch {
            statusNote = 'Could not reach Razorpay Route API to verify account status right now.';
          }
        } else if (rawAccountNumber) {
          try {
            const createRes = await fetch('https://api.razorpay.com/v2/accounts', {
              method: 'POST',
              headers: {
                Authorization: `Basic ${authHeader}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                email: existingAcc.email,
                phone: existingAcc.phone.replace(/[^0-9+]/g, '') || '9000000000',
                type: 'route',
                legal_business_name: legalName,
                business_type: 'individual',
                contact_name: legalName,
                profile: {
                  category: 'education',
                  subcategory: 'college_campus',
                  addresses: {
                    registered: {
                      street1: 'PSG Institute of Technology and Applied Research',
                      street2: 'Avinashi Road, Neelambur',
                      city: 'Coimbatore',
                      state: 'TAMIL NADU',
                      postal_code: '641062',
                      country: 'IN',
                    },
                  },
                },
                notes: {
                  campusUserId: existingAcc.id,
                  department: existingAcc.department,
                },
              }),
            });
            const createData = (await createRes.json()) as {
              id?: string;
              status?: string;
              error?: { description?: string };
            };
            if (createRes.ok && createData.id) {
              razorpayAccountId = createData.id;
              status = mapRazorpayAccountStatus(createData.status);
              routeVerified = status === 'activated';
              statusNote = routeVerified
                ? `Linked Account ${createData.id} created & activated on Razorpay Route.`
                : `Linked Account ${createData.id} created on Razorpay Route (status: ${createData.status || 'created'}). Complete bank/PAN KYC approval in Razorpay Route before direct transfers go live.`;
            } else {
              statusNote =
                createData?.error?.description ||
                'Razorpay Route Linked Account creation requires Route feature approval & KYC on the platform Razorpay merchant account.';
            }
          } catch {
            statusNote =
              'Unable to contact Razorpay Route API. Masked payout profile saved locally pending Route KYC verification.';
          }
        }
      } else if (last4) {
        status = 'pending_kyc';
        statusNote = nextQrImage
          ? 'Payment QR Code & masked bank profile saved.'
          : 'Bank details saved & masked.';
      }

      const payoutAccount: SellerPayoutAccount = {
        legalName,
        bankAccountLast4: last4,
        ifscCode: ifscCode || existingAcc.payoutAccount?.ifscCode,
        upiVpa: upiVpa || undefined,
        paymentQrImage: nextQrImage,
        qrUpdatedAt: nextQrImage ? nowStamp() : undefined,
        razorpayAccountId: razorpayAccountId || undefined,
        status,
        routeVerified,
        lastCheckedAt: nowStamp(),
        statusNote,
      };

      campusState.registeredAccounts = campusState.registeredAccounts.map((acc) =>
        acc.email.toLowerCase() === existingAcc.email.toLowerCase() ? { ...acc, payoutAccount } : acc
      );

      persistState();
      broadcastUpdate('resources');

      const updatedAcc = campusState.registeredAccounts.find(
        (a) => a.email.toLowerCase() === existingAcc.email.toLowerCase()
      )!;
      return res.json({
        ok: true,
        payoutAccount: maskPayoutAccount(payoutAccount),
        updatedUser: toSessionUser(updatedAcc),
        state: buildScopedStateForUser(toSessionUser(updatedAcc)),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save payout account.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/admin/sellers/:email/payout-status', requireAdmin, async (req: AuthedRequest, res) => {
    const targetEmail = String(req.params.email || '').trim().toLowerCase();
    const targetAcc = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === targetEmail);
    if (!targetAcc || !targetAcc.payoutAccount) {
      return res.status(404).json({ ok: false, error: 'Seller payout account not found.' });
    }

    const cfg = getRazorpayConfig();
    if (!cfg.configured || !cfg.routeEnabled || !targetAcc.payoutAccount.razorpayAccountId) {
      return res.status(400).json({
        ok: false,
        error:
          'Seller must have a Razorpay Linked Account ID (acc_...) and RAZORPAY_ROUTE_ENABLED=true to verify with Razorpay Route API.',
      });
    }

    try {
      const authHeader = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');
      const rzpRes = await fetch(
        `https://api.razorpay.com/v2/accounts/${encodeURIComponent(targetAcc.payoutAccount.razorpayAccountId)}`,
        { headers: { Authorization: `Basic ${authHeader}` } }
      );
      const data = (await rzpRes.json()) as {
        id?: string;
        status?: string;
        error?: { description?: string };
      };
      if (!rzpRes.ok || !data.id) {
        return res.status(400).json({
          ok: false,
          error: data?.error?.description || 'Failed to fetch account status from Razorpay Route.',
        });
      }

      const nextStatus = mapRazorpayAccountStatus(data.status);
      const nextPayout: SellerPayoutAccount = {
        ...targetAcc.payoutAccount,
        status: nextStatus,
        routeVerified: nextStatus === 'activated',
        lastCheckedAt: nowStamp(),
        statusNote:
          nextStatus === 'activated'
            ? `Razorpay Route Linked Account ${data.id} is activated for direct seller settlement.`
            : `Razorpay Route status: ${data.status || 'created'}. Seller KYC still required before direct transfers.`,
      };

      campusState.registeredAccounts = campusState.registeredAccounts.map((acc) =>
        acc.email.toLowerCase() === targetEmail ? { ...acc, payoutAccount: nextPayout } : acc
      );
      persistState();
      broadcastUpdate('resources');

      return res.json({ ok: true, payoutAccount: maskPayoutAccount(nextPayout) });
    } catch {
      return res.status(502).json({ ok: false, error: 'Could not connect to Razorpay Route API.' });
    }
  });

  // --- Payment Gateway Config, Orders, Verification, Webhook ---
  app.get('/api/payments/config', requireAuth, (_req: AuthedRequest, res) => {
    const cfg = getRazorpayConfig();
    res.json({
      ok: true,
      razorpayConfigured: cfg.configured,
      routeEnabled: cfg.routeEnabled,
      mode: cfg.mode,
    });
  });

  app.post('/api/payments/create-order', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const buyer = req.authUser!;
      const body = req.body || {};
      const actionType = body.actionType as 'Purchase' | 'Rent' | 'Fine';
      const resourceId = String(body.resourceId || '');
      const negotiationId = body.negotiationId ? String(body.negotiationId) : undefined;
      const fineTxId = body.fineTxId ? String(body.fineTxId) : undefined;
      const paymentMethod = body.paymentMethod as PaymentMethod;
      const buyerPhone = String(body.buyerPhone ?? buyer.phone ?? '').trim();
      const buyerWhatsapp = String(body.buyerWhatsapp ?? buyer.whatsapp ?? buyerPhone).trim();
      const rentWeeks = Math.max(1, Math.floor(Number(body.rentWeeks || 1)));
      const rentReturnDate = body.rentReturnDate ? String(body.rentReturnDate) : undefined;
      const rentMutualNote = body.rentMutualNote ? String(body.rentMutualNote) : undefined;

      if (!['Purchase', 'Rent', 'Fine'].includes(actionType)) {
        return res.status(400).json({ ok: false, error: 'Invalid payment order type.' });
      }
      if (!paymentMethod) {
        return res.status(400).json({ ok: false, error: 'Please select a payment method.' });
      }
      if (actionType !== 'Fine' && (!buyerPhone || !buyerWhatsapp)) {
        return res.status(400).json({ ok: false, error: 'Phone and WhatsApp numbers are required before payment.' });
      }

      // Persist buyer's contact numbers if newly entered during quick checkout
      if (buyerPhone && buyerWhatsapp && (buyerPhone !== buyer.phone || buyerWhatsapp !== buyer.whatsapp)) {
        campusState.registeredAccounts = campusState.registeredAccounts.map((a) =>
          a.email.toLowerCase() === buyer.email.toLowerCase()
            ? { ...a, phone: buyerPhone, whatsapp: buyerWhatsapp }
            : a
        );
      }

      // Compute authoritative amount & seller identity from DB
      let amountInr = 0;
      let listedPriceInr: number | undefined;
      let resourceName = '';
      let sellerId = '';
      let sellerEmail: string | undefined;
      let sellerName = '';

      if (actionType === 'Fine') {
        const fineTx = campusState.transactions.find((t) => t.id === fineTxId);
        if (!fineTx) {
          return res.status(404).json({ ok: false, error: 'Transaction for damage fine not found.' });
        }
        if (fineTx.buyerId !== buyer.id && fineTx.buyerEmail?.toLowerCase() !== buyer.email.toLowerCase()) {
          return res.status(403).json({ ok: false, error: 'Only the borrower/buyer can pay this damage fine.' });
        }
        if (fineTx.damageFineStatus === 'Paid by Buyer') {
          return res.status(409).json({ ok: false, error: 'This damage fine has already been paid.' });
        }
        amountInr = Math.max(0, Math.round(Number(fineTx.damageFineAmount) || 0));
        if (amountInr <= 0) {
          return res.status(400).json({ ok: false, error: 'No payable damage fine amount found on this order.' });
        }
        resourceName = fineTx.resourceName;
        sellerId = fineTx.sellerId || '';
        sellerEmail = fineTx.sellerEmail;
        sellerName = fineTx.sellerName || fineTx.counterpartName;
      } else {
        const resource = campusState.resources.find((r) => r.id === resourceId);
        if (!resource) {
          return res.status(404).json({ ok: false, error: 'Resource not found.' });
        }
        if (resource.status === 'Sold' || resource.quantity <= 0) {
          return res.status(409).json({ ok: false, error: 'This resource is already Sold Out.' });
        }
        if (
          resource.sellerId === buyer.id ||
          (resource.sellerEmail && resource.sellerEmail.toLowerCase() === buyer.email.toLowerCase())
        ) {
          return res.status(400).json({ ok: false, error: 'You cannot purchase or rent your own listing.' });
        }

        resourceName = resource.name;
        sellerId = resource.sellerId;
        sellerEmail = resource.sellerEmail;
        sellerName = resource.sellerName;
        listedPriceInr =
          actionType === 'Rent' ? Math.round(resource.price * rentWeeks) : Math.round(resource.price);

        if (negotiationId) {
          const neg = campusState.negotiations.find((n) => n.id === negotiationId);
          if (!neg || neg.resourceId !== resource.id) {
            return res.status(404).json({ ok: false, error: 'Negotiation not found for this listing.' });
          }
          if (neg.buyerId !== buyer.id && neg.buyerEmail?.toLowerCase() !== buyer.email.toLowerCase()) {
            return res.status(403).json({ ok: false, error: 'Forbidden: Not your negotiation.' });
          }
          if (neg.status !== 'Accepted' || !neg.agreedPrice) {
            return res.status(400).json({ ok: false, error: 'Negotiation must be Accepted before checkout.' });
          }
          if (neg.purchasedTxId) {
            return res.status(409).json({ ok: false, error: 'This negotiated deal has already been completed.' });
          }
          amountInr =
            actionType === 'Rent' ? Math.round(neg.agreedPrice * rentWeeks) : Math.round(neg.agreedPrice);
        } else {
          amountInr = listedPriceInr;
        }
      }

      if (!Number.isFinite(amountInr) || amountInr <= 0) {
        return res.status(400).json({ ok: false, error: 'Invalid payable amount.' });
      }

      const sellerAcc = findSellerAccount(sellerId, sellerEmail);
      const sellerPayout = sellerAcc?.payoutAccount;
      const listingObj = campusState.resources.find((r) => r.id === resourceId);
      const effectiveSellerQr = listingObj?.sellerPaymentQr || sellerPayout?.paymentQrImage;
      const effectiveSellerUpi = sellerPayout?.upiVpa;

      const isUpiOnlineMethod =
        paymentMethod === 'Google Pay (GPay)' ||
        paymentMethod === 'PhonePe' ||
        paymentMethod === 'Paytm' ||
        paymentMethod === 'BHIM / Other UPI';

      // Prevent duplicate active or already-paid orders for same buyer + resource/fine
      const now = Date.now();
      const duplicate = campusState.paymentOrders.find(
        (o) =>
          o.buyerEmail.toLowerCase() === buyer.email.toLowerCase() &&
          o.actionType === actionType &&
          (actionType === 'Fine' ? o.fineTxId === fineTxId : o.resourceId === resourceId) &&
          (o.status === 'Paid' ||
            o.status === 'Pending Verification' ||
            ((o.status === 'Created' || o.status === 'Pending') && o.expiresAt > now))
      );
      if (duplicate) {
        if (duplicate.status === 'Paid') {
          return res.status(409).json({ ok: false, error: 'Payment has already been completed for this item.' });
        }
        if (duplicate.status === 'Pending Verification') {
          return res.json({
            ok: true,
            reused: true,
            order: duplicate,
            sellerQr:
              duplicate.gateway === 'seller_qr'
                ? {
                    qrImage: duplicate.sellerQrImage,
                    upiVpa: duplicate.sellerUpiId,
                    sellerName,
                    amountInr: duplicate.amountInr,
                  }
                : undefined,
          });
        }
        if (duplicate.paymentMethod === paymentMethod && duplicate.amountInr === amountInr) {
          if (duplicate.gateway === 'seller_qr') {
            // Refresh seller QR image if seller updated it
            if (effectiveSellerQr && !duplicate.sellerQrImage) duplicate.sellerQrImage = effectiveSellerQr;
            if (effectiveSellerUpi && !duplicate.sellerUpiId) duplicate.sellerUpiId = effectiveSellerUpi;
            return res.json({
              ok: true,
              reused: true,
              order: duplicate,
              sellerQr: {
                qrImage: duplicate.sellerQrImage,
                upiVpa: duplicate.sellerUpiId,
                sellerName,
                amountInr: duplicate.amountInr,
              },
            });
          }
          const cfg = getRazorpayConfig();
          return res.json({
            ok: true,
            reused: true,
            order: duplicate,
            razorpay:
              duplicate.gateway === 'razorpay' && cfg.configured
                ? {
                    keyId: cfg.keyId,
                    orderId: duplicate.gatewayOrderId,
                    amount: duplicate.amountPaise,
                    currency: 'INR',
                    name: 'RE:SOURCE · PSG iTech',
                    description: `${actionType}: ${resourceName} (Seller: ${sellerName})`,
                    prefill: {
                      name: buyer.name,
                      email: buyer.email,
                      contact: buyerPhone.replace(/\s+/g, ''),
                    },
                  }
                : undefined,
          });
        }
        duplicate.status = 'Cancelled';
      }

      const isCampusOffline =
        paymentMethod === 'Cash on Campus Handover' || paymentMethod === 'Mutual Deal (Settle with Owner)';

      if (isCampusOffline) {
        const orderId = `ord-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        const handoverOrder: PaymentOrder = {
          id: orderId,
          gateway: 'campus_handover',
          actionType,
          resourceId: resourceId || fineTxId || '',
          resourceName,
          negotiationId,
          fineTxId,
          buyerId: buyer.id,
          buyerEmail: buyer.email,
          buyerName: buyer.name,
          sellerId,
          sellerEmail,
          sellerName,
          listedPriceInr,
          amountInr,
          amountPaise: amountInr * 100,
          paymentMethod,
          status: 'Campus Handover',
          settlementSellerId: sellerId,
          settlementSellerName: sellerName,
          settlementSellerEmail: sellerEmail,
          settlementMode: 'campus_handover',
          settlementStatus: 'Campus Handover',
          settlementNote: `Direct campus handover between ${buyer.name} and ${sellerName} (${paymentMethod}).`,
          rentDuration: actionType === 'Rent' ? `${rentWeeks} Week(s)` : undefined,
          rentReturnDate,
          rentMutualNote,
          buyerPhone,
          buyerWhatsapp,
          createdAt: nowStamp(),
          expiresAt: now + 10 * 60 * 1000,
        };
        campusState.paymentOrders = [handoverOrder, ...campusState.paymentOrders];

        if (actionType === 'Fine' && fineTxId) {
          campusState.transactions = campusState.transactions.map((t) =>
            t.id === fineTxId
              ? {
                  ...t,
                  damageFineStatus: 'Paid by Buyer',
                  damageFinePaymentMethod: paymentMethod,
                  damageFinePaymentRef: paymentMethod,
                  paymentOrderId: orderId,
                  paymentStatus: 'Campus Handover',
                  settlementSellerId: sellerId,
                  settlementSellerName: sellerName,
                  settlementSellerEmail: sellerEmail,
                  settlementMode: 'campus_handover',
                  settlementStatus: 'Campus Handover',
                  status: `Damage Fine Settled Mutually (${paymentMethod})`,
                }
              : t
          );
          campusState.mediationCases = campusState.mediationCases.map((mc) =>
            mc.transactionId === fineTxId ? { ...mc, status: 'Paid', updatedAt: nowStamp() } : mc
          );
        } else {
          const resObj = campusState.resources.find((r) => r.id === resourceId);
          const tx: CampusTransaction = {
            id: `tx-${Date.now()}`,
            type: actionType === 'Rent' ? 'Rent' : 'Purchase',
            resourceId,
            resourceName,
            fromDept: resObj?.department || 'CSE',
            toDept: buyer.department,
            counterpartName: sellerName,
            buyerId: buyer.id,
            buyerName: buyer.name,
            buyerEmail: buyer.email,
            buyerPhone,
            buyerWhatsapp,
            sellerId,
            sellerName,
            sellerEmail,
            sellerPhone: resObj?.sellerPhone,
            sellerWhatsapp: resObj?.sellerWhatsapp,
            paymentMethod,
            paymentReference: paymentMethod,
            paymentOrderId: orderId,
            paymentStatus: 'Campus Handover',
            settlementSellerId: sellerId,
            settlementSellerName: sellerName,
            settlementSellerEmail: sellerEmail,
            settlementMode: 'campus_handover',
            settlementStatus: 'Campus Handover',
            settlementNote: handoverOrder.settlementNote,
            negotiationId,
            status:
              actionType === 'Rent'
                ? `Rental Mutual Deal (${rentWeeks}w) · ${paymentMethod}`
                : `Reserved · ${paymentMethod}`,
            borrowStatus: actionType === 'Rent' ? 'Requested' : undefined,
            rentDuration: actionType === 'Rent' ? `${rentWeeks} Week(s)` : undefined,
            returnDate: rentReturnDate || (actionType === 'Rent' ? '2026-12-12' : undefined),
            handoverPhoto: resObj?.images?.[0],
            note: rentMutualNote,
            date: new Date().toISOString().slice(0, 10),
            amount: amountInr,
          };
          handoverOrder.transactionId = tx.id;
          campusState.transactions = [tx, ...campusState.transactions];
          if (actionType === 'Purchase' && resObj) {
            campusState.resources = campusState.resources.map((r) =>
              r.id === resObj.id
                ? { ...r, quantity: Math.max(0, r.quantity - 1), status: r.quantity - 1 <= 0 ? 'Sold' : r.status }
                : r
            );
          }
          if (negotiationId) {
            campusState.negotiations = campusState.negotiations.map((n) =>
              n.id === negotiationId ? { ...n, purchasedTxId: tx.id } : n
            );
          }
        }

        pushNotification(
          `${buyer.name} confirmed ${actionType} (${paymentMethod}) for "${resourceName}" (₹${amountInr}).`,
          sellerEmail
        );
        persistState();
        broadcastUpdate('orders', [buyer.email, sellerEmail || '']);
        return res.json({ ok: true, order: handoverOrder, state: buildScopedStateForUser(buyer) });
      }

      // Seller Uploaded QR Code / UPI Direct Scan & Pay (GPay, PhonePe, Paytm, BHIM UPI)
      if (isUpiOnlineMethod && (effectiveSellerQr || effectiveSellerUpi)) {
        const qrOrderId = `ord-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
        const qrOrder: PaymentOrder = {
          id: qrOrderId,
          gateway: 'seller_qr',
          sellerQrImage: effectiveSellerQr,
          sellerUpiId: effectiveSellerUpi,
          actionType,
          resourceId: resourceId || fineTxId || '',
          resourceName,
          negotiationId,
          fineTxId,
          buyerId: buyer.id,
          buyerEmail: buyer.email,
          buyerName: buyer.name,
          sellerId,
          sellerEmail,
          sellerName,
          listedPriceInr,
          amountInr,
          amountPaise: amountInr * 100,
          paymentMethod,
          status: 'Pending',
          settlementSellerId: sellerId,
          settlementSellerName: sellerName,
          settlementSellerEmail: sellerEmail,
          settlementMode: 'seller_qr_direct',
          settlementStatus: 'Awaiting Seller Confirmation',
          settlementNote: `Direct UPI QR scan & pay to ${sellerName}. Seller confirms receipt after checking UPI app.`,
          rentDuration: actionType === 'Rent' ? `${rentWeeks} Week(s)` : undefined,
          rentReturnDate,
          rentMutualNote,
          buyerPhone,
          buyerWhatsapp,
          createdAt: nowStamp(),
          expiresAt: now + 15 * 60 * 1000,
        };
        campusState.paymentOrders = [qrOrder, ...campusState.paymentOrders];
        persistState();

        return res.json({
          ok: true,
          order: qrOrder,
          sellerQr: {
            qrImage: effectiveSellerQr,
            upiVpa: effectiveSellerUpi,
            sellerName,
            amountInr,
          },
        });
      }

      // If no seller QR was uploaded, check Razorpay credentials before failing with helpful prompt
      const cfg = getRazorpayConfig();
      if (!cfg.configured) {
        return res.status(isUpiOnlineMethod ? 400 : 503).json({
          ok: false,
          missingSellerQr: isUpiOnlineMethod && !effectiveSellerQr && !effectiveSellerUpi,
          missingGatewayConfig: !cfg.configured,
          missingVars: ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'],
          error:
            isUpiOnlineMethod && !effectiveSellerQr && !effectiveSellerUpi
              ? `${sellerName} hasn't uploaded their Payment QR Code yet. You can notify ${sellerName} to upload their QR Code in Dashboard, or switch to Campus Cash Handover.`
              : 'Online Card/NetBanking gateway is not configured yet. Ask the seller to upload their UPI Payment QR Code or use Campus Handover.',
        });
      }

      const amountPaise = Math.round(amountInr * 100);
      const localOrderId = `ord-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const authHeader = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');

      const sellerCanReceiveRouteTransfer = Boolean(
        cfg.routeEnabled && sellerPayout?.routeVerified && sellerPayout?.razorpayAccountId
      );

      const settlementMode: SettlementMode = sellerCanReceiveRouteTransfer
        ? 'razorpay_route_transfer'
        : 'marketplace_escrow';
      const settlementStatus: SettlementStatus = sellerCanReceiveRouteTransfer ? 'Pending' : 'Awaiting Seller KYC';
      const settlementNote = sellerCanReceiveRouteTransfer
        ? `Razorpay Route split transfer linked to seller ${sellerName} (${sellerPayout!.razorpayAccountId}).`
        : `Collected via RE:SOURCE marketplace Razorpay order for ${sellerName}. Direct automated payout requires seller Razorpay Route onboarding & KYC approval (settled via marketplace payout until verified).`;

      const orderBody: Record<string, unknown> = {
        amount: amountPaise,
        currency: 'INR',
        receipt: localOrderId,
        notes: {
          localOrderId,
          actionType,
          resourceId: resourceId || fineTxId || '',
          buyerEmail: buyer.email,
          sellerId,
          sellerEmail: sellerEmail || '',
          sellerName,
          paymentMethod,
          settlementMode,
          ...(negotiationId ? { negotiationId } : {}),
        },
      };

      if (sellerCanReceiveRouteTransfer && sellerPayout?.razorpayAccountId) {
        orderBody.transfers = [
          {
            account: sellerPayout.razorpayAccountId,
            amount: amountPaise,
            currency: 'INR',
            notes: {
              localOrderId,
              resourceId: resourceId || fineTxId || '',
              sellerEmail: sellerEmail || '',
              sellerName,
            },
            on_hold: false,
          },
        ];
      }

      const rzpRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(orderBody),
      });

      const rzpData = (await rzpRes.json()) as {
        id?: string;
        amount?: number;
        currency?: string;
        transfers?: Array<{ id?: string }>;
        error?: { description?: string };
      };

      if (!rzpRes.ok || !rzpData.id) {
        return res.status(502).json({
          ok: false,
          error: rzpData?.error?.description || 'Failed to create payment gateway order with Razorpay.',
        });
      }

      const newOrder: PaymentOrder = {
        id: localOrderId,
        gateway: 'razorpay',
        gatewayOrderId: rzpData.id,
        actionType,
        resourceId: resourceId || fineTxId || '',
        resourceName,
        negotiationId,
        fineTxId,
        buyerId: buyer.id,
        buyerEmail: buyer.email,
        buyerName: buyer.name,
        sellerId,
        sellerEmail,
        sellerName,
        listedPriceInr,
        amountInr,
        amountPaise,
        paymentMethod,
        status: 'Pending',
        settlementSellerId: sellerId,
        settlementSellerName: sellerName,
        settlementSellerEmail: sellerEmail,
        settlementMode,
        settlementStatus,
        settlementNote,
        razorpayAccountId: sellerCanReceiveRouteTransfer ? sellerPayout?.razorpayAccountId : undefined,
        razorpayTransferId: rzpData.transfers?.[0]?.id,
        rentDuration: actionType === 'Rent' ? `${rentWeeks} Week(s)` : undefined,
        rentReturnDate,
        rentMutualNote,
        buyerPhone,
        buyerWhatsapp,
        createdAt: nowStamp(),
        expiresAt: now + 10 * 60 * 1000,
      };

      campusState.paymentOrders = [newOrder, ...campusState.paymentOrders];
      persistState();

      return res.json({
        ok: true,
        order: newOrder,
        razorpay: {
          keyId: cfg.keyId,
          orderId: rzpData.id,
          amount: amountPaise,
          currency: 'INR',
          name: 'RE:SOURCE · PSG iTech',
          description: `${actionType}: ${resourceName} (Seller: ${sellerName})`,
          prefill: {
            name: buyer.name,
            email: buyer.email,
            contact: buyerPhone.replace(/\s+/g, ''),
          },
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to initiate payment order.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/payments/verify', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const buyer = req.authUser!;
      const orderId = String(req.body?.orderId || '');
      const razorpayOrderId = String(req.body?.razorpay_order_id || '');
      const razorpayPaymentId = String(req.body?.razorpay_payment_id || '');
      const razorpaySignature = String(req.body?.razorpay_signature || '');

      const order = campusState.paymentOrders.find((o) => o.id === orderId);
      if (!order) {
        return res.status(404).json({ ok: false, error: 'Payment order not found.' });
      }
      if (order.buyerEmail.toLowerCase() !== buyer.email.toLowerCase()) {
        return res.status(403).json({ ok: false, error: 'Forbidden: Order belongs to another user.' });
      }
      if (order.status === 'Paid') {
        return res.json({ ok: true, order, state: buildScopedStateForUser(buyer) });
      }
      if (Date.now() > order.expiresAt) {
        order.status = 'Timed Out';
        persistState();
        return res.status(408).json({ ok: false, error: 'Payment session timed out. Please initiate a fresh order.' });
      }

      const cfg = getRazorpayConfig();
      if (!cfg.configured) {
        return res.status(503).json({ ok: false, error: 'Payment gateway secret is not configured.' });
      }

      if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature || razorpayOrderId !== order.gatewayOrderId) {
        return res.status(400).json({ ok: false, error: 'Invalid payment verification payload.' });
      }

      const expectedSig = crypto
        .createHmac('sha256', cfg.keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest('hex');

      if (!safeTimingEqualHex(expectedSig, razorpaySignature)) {
        order.status = 'Failed';
        order.failureReason = 'Gateway signature mismatch.';
        persistState();
        return res.status(400).json({ ok: false, error: 'Payment signature verification failed.' });
      }

      // Confirm real payment status directly with Razorpay server API
      const authHeader = Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString('base64');
      const rzpPayRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`, {
        headers: { Authorization: `Basic ${authHeader}` },
      });
      const rzpPayData = (await rzpPayRes.json()) as {
        id?: string;
        order_id?: string;
        amount?: number;
        status?: string;
        error_description?: string;
      };

      if (
        !rzpPayRes.ok ||
        rzpPayData.order_id !== order.gatewayOrderId ||
        rzpPayData.amount !== order.amountPaise ||
        (rzpPayData.status !== 'captured' && rzpPayData.status !== 'authorized')
      ) {
        order.status = rzpPayData.status === 'failed' ? 'Failed' : 'Pending';
        order.failureReason = rzpPayData.error_description || `Gateway status: ${rzpPayData.status || 'unknown'}`;
        persistState();
        return res.status(402).json({
          ok: false,
          status: order.status,
          error: order.failureReason,
        });
      }

      // If this was a Razorpay Route order, try querying the Route transfers attached to the order/payment
      let transferId = order.razorpayTransferId;
      if (!transferId && order.settlementMode === 'razorpay_route_transfer' && order.gatewayOrderId) {
        try {
          const trRes = await fetch(
            `https://api.razorpay.com/v1/orders/${encodeURIComponent(order.gatewayOrderId)}/transfers`,
            { headers: { Authorization: `Basic ${authHeader}` } }
          );
          if (trRes.ok) {
            const trData = (await trRes.json()) as { items?: Array<{ id?: string }> };
            transferId = trData?.items?.[0]?.id || transferId;
          }
        } catch {
          // Non-fatal: webhook transfer.processed will update transfer ID asynchronously
        }
      }

      const result = finalizePaidOrder(order, razorpayPaymentId, transferId);
      broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);

      return res.json({
        ok: true,
        order: result.order,
        transaction: result.tx,
        state: buildScopedStateForUser(buyer),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Payment verification failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // Buyer submits UPI Transaction / UTR proof after scanning Seller QR Code
  app.post('/api/payments/qr-submit', requireAuth, (req: AuthedRequest, res) => {
    try {
      const buyer = req.authUser!;
      const orderId = String(req.body?.orderId || '');
      const rawRef = String(req.body?.upiTransactionRef || '').trim();
      const upiTransactionRef = rawRef.replace(/\s+/g, '');

      const order = campusState.paymentOrders.find((o) => o.id === orderId);
      if (!order) {
        return res.status(404).json({ ok: false, error: 'Payment order not found.' });
      }
      if (order.buyerEmail.toLowerCase() !== buyer.email.toLowerCase()) {
        return res.status(403).json({ ok: false, error: 'Forbidden: Order belongs to another user.' });
      }
      if (order.gateway !== 'seller_qr') {
        return res.status(400).json({ ok: false, error: 'This order does not use seller QR payment.' });
      }
      if (order.status === 'Paid') {
        return res.json({ ok: true, order, state: buildScopedStateForUser(buyer) });
      }
      if (Date.now() > order.expiresAt && order.status !== 'Pending Verification') {
        order.status = 'Timed Out';
        persistState();
        return res.status(408).json({ ok: false, error: 'QR payment session expired. Please initiate a fresh order.' });
      }
      if (!/^[A-Za-z0-9._-]{6,64}$/.test(upiTransactionRef)) {
        return res.status(400).json({
          ok: false,
          error: 'Enter a valid UPI Transaction ID / UTR reference number (at least 6 letters/digits from your payment app).',
        });
      }

      const proofCheck = sanitizeSafeImageDataUrl(req.body?.paymentProofImage);
      if (proofCheck.ok === false) {
        return res.status(400).json({ ok: false, error: proofCheck.error });
      }

      order.status = 'Pending Verification';
      order.upiTransactionRef = upiTransactionRef;
      if (proofCheck.value) order.paymentProofImage = proofCheck.value;
      order.settlementMode = 'seller_qr_direct';
      order.settlementStatus = 'Awaiting Seller Confirmation';
      order.settlementNote = `Buyer submitted UTR ${upiTransactionRef} after scanning ${order.sellerName}'s QR Code. Waiting for seller confirmation.`;

      if (order.actionType === 'Fine' && order.fineTxId) {
        order.transactionId = order.fineTxId;
        campusState.transactions = campusState.transactions.map((t) =>
          t.id === order.fineTxId
            ? {
                ...t,
                paymentOrderId: order.id,
                paymentMethod: order.paymentMethod,
                paymentReference: upiTransactionRef,
                paymentProofImage: order.paymentProofImage,
                paymentStatus: 'Pending Verification',
                settlementStatus: 'Awaiting Seller Confirmation',
                settlementNote: order.settlementNote,
                status: `QR Fine Proof Submitted (UTR: ${upiTransactionRef}) · Awaiting Seller Confirmation`,
              }
            : t
        );
      } else {
        const resObj = campusState.resources.find((r) => r.id === order.resourceId);
        const txId = order.transactionId || `tx-${Date.now()}`;
        const pendingTx: CampusTransaction = {
          id: txId,
          type: order.actionType === 'Rent' ? 'Rent' : 'Purchase',
          resourceId: order.resourceId,
          resourceName: order.resourceName,
          fromDept: resObj?.department || 'CSE',
          toDept: buyer.department,
          counterpartName: order.sellerName,
          buyerId: buyer.id,
          buyerName: buyer.name,
          buyerEmail: buyer.email,
          buyerPhone: order.buyerPhone,
          buyerWhatsapp: order.buyerWhatsapp,
          sellerId: order.sellerId,
          sellerName: order.sellerName,
          sellerEmail: order.sellerEmail,
          sellerPhone: resObj?.sellerPhone,
          sellerWhatsapp: resObj?.sellerWhatsapp,
          paymentMethod: order.paymentMethod,
          paymentReference: upiTransactionRef,
          paymentProofImage: order.paymentProofImage,
          paymentOrderId: order.id,
          paymentStatus: 'Pending Verification',
          settlementSellerId: order.settlementSellerId || order.sellerId,
          settlementSellerName: order.settlementSellerName || order.sellerName,
          settlementSellerEmail: order.settlementSellerEmail || order.sellerEmail,
          settlementMode: 'seller_qr_direct',
          settlementStatus: 'Awaiting Seller Confirmation',
          settlementNote: order.settlementNote,
          negotiationId: order.negotiationId,
          status: `QR Paid (UTR: ${upiTransactionRef}) · Awaiting Seller Confirmation`,
          borrowStatus: order.actionType === 'Rent' ? 'Requested' : undefined,
          rentDuration: order.rentDuration,
          returnDate: order.rentReturnDate || (order.actionType === 'Rent' ? '2026-12-12' : undefined),
          handoverPhoto: resObj?.images?.[0],
          note: order.rentMutualNote,
          date: new Date().toISOString().slice(0, 10),
          amount: order.amountInr,
        };
        order.transactionId = txId;
        if (campusState.transactions.some((t) => t.id === txId)) {
          campusState.transactions = campusState.transactions.map((t) => (t.id === txId ? pendingTx : t));
        } else {
          campusState.transactions = [pendingTx, ...campusState.transactions];
        }
        if (order.actionType === 'Purchase' && resObj && resObj.quantity === 1 && resObj.status === 'Available') {
          campusState.resources = campusState.resources.map((r) =>
            r.id === resObj.id ? { ...r, status: 'Reserved' } : r
          );
        }
      }

      pushNotification(
        `${buyer.name} scanned your QR & paid ₹${order.amountInr} for "${order.resourceName}" (UTR: ${upiTransactionRef}). Confirm receipt in Dashboard > Selling History.`,
        order.sellerEmail
      );
      pushNotification(
        `Payment proof (UTR: ${upiTransactionRef}) sent to ${order.sellerName} for confirmation.`,
        order.buyerEmail
      );

      persistState();
      broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
      return res.json({
        ok: true,
        order,
        state: buildScopedStateForUser(buyer),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to submit QR payment proof.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // Seller confirms (or rejects) receipt of QR scan payment
  app.post('/api/payments/qr-confirm', requireAuth, (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      const orderId = String(req.body?.orderId || '');
      const confirmed = Boolean(req.body?.confirmed);
      const note = String(req.body?.note || '').trim();

      const order = campusState.paymentOrders.find(
        (o) => o.id === orderId || o.transactionId === orderId || o.fineTxId === orderId
      );
      if (!order) {
        return res.status(404).json({ ok: false, error: 'Payment order not found.' });
      }
      const isSeller =
        order.sellerId === actor.id ||
        (Boolean(order.sellerEmail) && order.sellerEmail!.toLowerCase() === actor.email.toLowerCase());
      if (!isSeller && !isMainCreatorEmail(actor.email)) {
        return res.status(403).json({ ok: false, error: 'Only the seller can confirm receipt of this QR payment.' });
      }
      if (order.gateway !== 'seller_qr') {
        return res.status(400).json({ ok: false, error: 'Order is not a seller QR payment.' });
      }

      if (confirmed) {
        if (order.status === 'Paid') {
          return res.json({ ok: true, order, state: buildScopedStateForUser(actor) });
        }
        order.qrConfirmedBySeller = true;
        order.qrConfirmedAt = nowStamp();
        order.settlementMode = 'seller_qr_direct';
        order.settlementStatus = 'Confirmed by Seller';
        order.settlementNote = `Seller ${order.sellerName} confirmed receiving ₹${order.amountInr} directly via ${order.paymentMethod} (UTR: ${order.upiTransactionRef || 'N/A'}).`;
        const result = finalizePaidOrder(order, order.upiTransactionRef || `QR-${order.id}`);
        broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
        broadcastUpdate('resources');
        return res.json({
          ok: true,
          order: result.order,
          transaction: result.tx,
          state: buildScopedStateForUser(actor),
        });
      } else {
        order.status = 'Failed';
        order.qrConfirmedBySeller = false;
        order.failureReason = note || 'Seller could not verify UPI payment receipt yet.';
        order.settlementStatus = 'Pending';
        if (order.transactionId) {
          campusState.transactions = campusState.transactions.map((t) =>
            t.id === order.transactionId
              ? {
                  ...t,
                  paymentStatus: 'Failed',
                  status: `Payment Not Confirmed by Seller (${order.upiTransactionRef || 'Check UTR'})`,
                }
              : t
          );
        }
        if (order.actionType === 'Purchase') {
          campusState.resources = campusState.resources.map((r) =>
            r.id === order.resourceId && r.status === 'Reserved' ? { ...r, status: 'Available' } : r
          );
        }
        pushNotification(
          `${order.sellerName} could not verify your UPI payment (UTR: ${order.upiTransactionRef || 'N/A'}) for "${order.resourceName}". Please contact the seller or retry.`,
          order.buyerEmail
        );
        persistState();
        broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
        broadcastUpdate('resources');
        return res.json({ ok: true, order, state: buildScopedStateForUser(actor) });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to confirm QR payment.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // Buyer notifies seller to upload their Payment QR Code
  app.post('/api/payments/request-seller-qr', requireAuth, (req: AuthedRequest, res) => {
    const buyer = req.authUser!;
    const resourceId = String(req.body?.resourceId || '');
    const resObj = campusState.resources.find((r) => r.id === resourceId);
    if (!resObj) {
      return res.status(404).json({ ok: false, error: 'Resource not found.' });
    }
    pushNotification(
      `${buyer.name} wants to buy "${resObj.name}" online! Upload your Payment QR Code in Dashboard so buyers can scan & pay you directly.`,
      resObj.sellerEmail
    );
    persistState();
    broadcastUpdate('orders', [resObj.sellerEmail || '']);
    return res.json({ ok: true });
  });

  app.post('/api/payments/orders/:orderId/cancel', requireAuth, (req: AuthedRequest, res) => {
    const buyer = req.authUser!;
    const order = campusState.paymentOrders.find((o) => o.id === req.params.orderId);
    if (!order) return res.status(404).json({ ok: false, error: 'Order not found.' });
    if (order.buyerEmail.toLowerCase() !== buyer.email.toLowerCase()) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    if (order.status !== 'Paid') {
      order.status = 'Cancelled';
      order.failureReason = 'Cancelled by buyer.';
      persistState();
    }
    return res.json({ ok: true, order });
  });

  app.post('/api/payments/orders/:orderId/fail', requireAuth, (req: AuthedRequest, res) => {
    const buyer = req.authUser!;
    const order = campusState.paymentOrders.find((o) => o.id === req.params.orderId);
    if (!order) return res.status(404).json({ ok: false, error: 'Order not found.' });
    if (order.buyerEmail.toLowerCase() !== buyer.email.toLowerCase()) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    if (order.status !== 'Paid') {
      order.status = 'Failed';
      order.failureReason = String(req.body?.reason || 'Payment failed at gateway.');
      persistState();
    }
    return res.json({ ok: true, order });
  });

  app.get('/api/payments/orders/:orderId/status', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const order = campusState.paymentOrders.find((o) => o.id === req.params.orderId);
    if (!order) return res.status(404).json({ ok: false, error: 'Order not found.' });
    if (!isParticipant(order, user) && !isMainCreatorEmail(user.email)) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    if ((order.status === 'Pending' || order.status === 'Created') && Date.now() > order.expiresAt) {
      order.status = 'Timed Out';
      order.failureReason = 'Payment timed out after 10 minutes.';
      persistState();
    }
    return res.json({ ok: true, order, state: buildScopedStateForUser(user) });
  });

  // Real Razorpay Webhook Endpoint (HMAC-SHA256 verified against rawBody) — supports Route events
  app.post('/api/payments/webhook', (req: AuthedRequest, res) => {
    const cfg = getRazorpayConfig();
    if (!cfg.webhookSecret) {
      return res.status(503).json({ ok: false, error: 'RAZORPAY_WEBHOOK_SECRET not configured.' });
    }

    const sig = String(req.headers['x-razorpay-signature'] || '');
    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
    const expected = crypto.createHmac('sha256', cfg.webhookSecret).update(rawBody).digest('hex');

    if (!safeTimingEqualHex(expected, sig)) {
      return res.status(400).json({ ok: false, error: 'Invalid webhook signature.' });
    }

    const event = String(req.body?.event || '');
    const payEntity = req.body?.payload?.payment?.entity as
      | { id?: string; order_id?: string; amount?: number; error_description?: string }
      | undefined;

    if (payEntity?.order_id) {
      const order = campusState.paymentOrders.find((o) => o.gatewayOrderId === payEntity.order_id);
      if (order) {
        if (event === 'payment.captured' || event === 'order.paid') {
          if (payEntity.amount === order.amountPaise && payEntity.id) {
            finalizePaidOrder(order, payEntity.id);
            broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
          }
        } else if (event === 'payment.failed' && order.status !== 'Paid') {
          order.status = 'Failed';
          order.failureReason = payEntity.error_description || 'Payment failed (webhook).';
          persistState();
          broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
        }
      }
    }

    // Razorpay Route transfer & settlement events
    const transferEntity = req.body?.payload?.transfer?.entity as
      | { id?: string; source?: string; recipient?: string; notes?: { localOrderId?: string } }
      | undefined;
    if (transferEntity && (event === 'transfer.processed' || event === 'settlement.processed')) {
      const targetOrder = campusState.paymentOrders.find(
        (o) =>
          (transferEntity.notes?.localOrderId && o.id === transferEntity.notes.localOrderId) ||
          (transferEntity.source && o.gatewayPaymentId === transferEntity.source) ||
          (transferEntity.id && o.razorpayTransferId === transferEntity.id)
      );
      if (targetOrder) {
        targetOrder.settlementStatus = 'Settled to Seller';
        if (transferEntity.id) targetOrder.razorpayTransferId = transferEntity.id;
        campusState.transactions = campusState.transactions.map((tx) =>
          tx.id === targetOrder.transactionId || tx.paymentOrderId === targetOrder.id
            ? {
                ...tx,
                settlementStatus: 'Settled to Seller',
                razorpayTransferId: targetOrder.razorpayTransferId,
              }
            : tx
        );
        pushNotification(
          `Direct seller payout settled for "${targetOrder.resourceName}" (₹${targetOrder.amountInr}${
            transferEntity.id ? `, ${transferEntity.id}` : ''
          }).`,
          targetOrder.sellerEmail
        );
        persistState();
        broadcastUpdate('orders', [targetOrder.buyerEmail, targetOrder.sellerEmail || '']);
      }
    }

    // Razorpay Route Linked Account KYC status events
    const accountEntity = req.body?.payload?.account?.entity as
      | { id?: string; status?: string }
      | undefined;
    if (
      accountEntity?.id &&
      (event === 'account.activated' || event === 'account.under_review' || event === 'account.needs_clarification')
    ) {
      const nextStatus = mapRazorpayAccountStatus(accountEntity.status || event.replace('account.', ''));
      let matchedEmail: string | undefined;
      campusState.registeredAccounts = campusState.registeredAccounts.map((acc) => {
        const existingPayout = acc.payoutAccount;
        if (!existingPayout || existingPayout.razorpayAccountId !== accountEntity.id) return acc;
        matchedEmail = acc.email;
        return {
          ...acc,
          payoutAccount: {
            ...existingPayout,
            status: nextStatus,
            routeVerified: nextStatus === 'activated',
            lastCheckedAt: nowStamp(),
            statusNote:
              nextStatus === 'activated'
                ? `Verified via Razorpay Route (${accountEntity.id}). Direct seller transfers active.`
                : `Razorpay Route status updated: ${nextStatus}.`,
          },
        };
      });
      if (matchedEmail) {
        pushNotification(
          `Your Seller Payout account (${accountEntity.id}) status is now: ${nextStatus}.`,
          matchedEmail
        );
        persistState();
        broadcastUpdate('resources');
      }
    }

    return res.json({ ok: true });
  });

  // --- Non-Paid Campus Transactions (Donate, Borrow, Exchange) & Return Lifecycle ---
  app.post('/api/transactions/request', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const resourceId = String(req.body?.resourceId || '');
    const type = req.body?.type as 'Donate' | 'Borrow' | 'Exchange';
    if (!['Donate', 'Borrow', 'Exchange'].includes(type)) {
      return res.status(400).json({ ok: false, error: 'Use payment checkout for Sell and Rent transactions.' });
    }

    const resource = campusState.resources.find((r) => r.id === resourceId);
    if (!resource) {
      return res.status(404).json({ ok: false, error: 'Resource not found.' });
    }
    if (resource.status === 'Sold') {
      return res.status(400).json({ ok: false, error: 'This resource is no longer available.' });
    }

    const buyerPhone = String(req.body?.buyerPhone ?? user.phone ?? '').trim();
    const buyerWhatsapp = String(req.body?.buyerWhatsapp ?? user.whatsapp ?? buyerPhone).trim();
    if (!buyerPhone || !buyerWhatsapp) {
      return res.status(400).json({ ok: false, error: 'Phone and WhatsApp numbers are required.' });
    }

    const tx: CampusTransaction = {
      id: `tx-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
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
      status: type === 'Borrow' ? 'Borrow Requested' : `${type} Request Sent`,
      borrowStatus: type === 'Borrow' ? 'Requested' : undefined,
      returnDate: type === 'Borrow' ? String(req.body?.returnDate || '2026-12-12') : undefined,
      handoverPhoto: resource.images?.[0],
      counterOffer: req.body?.counterOffer ? String(req.body.counterOffer) : undefined,
      note: req.body?.note ? String(req.body.note) : undefined,
      date: new Date().toISOString().slice(0, 10),
      amount: 0,
    };

    campusState.transactions = [tx, ...campusState.transactions];
    awardGreenPoints(user.email, 25);
    pushNotification(`${type} request sent by ${user.name} for "${resource.name}".`, resource.sellerEmail);
    pushNotification(`${type} request confirmed for "${resource.name}" (+25 Green Points).`, user.email);
    persistState();
    broadcastUpdate('orders', [user.email, resource.sellerEmail || '']);

    return res.json({ ok: true, transaction: tx, state: buildScopedStateForUser(user) });
  });

  app.patch('/api/transactions/:id/status', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });
    if (!isParticipant(tx, user) && !isMainCreatorEmail(user.email)) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }

    const status = String(req.body?.status || tx.status);
    const borrowStatus = req.body?.borrowStatus as BorrowLifecycleStatus | undefined;

    campusState.transactions = campusState.transactions.map((t) =>
      t.id === tx.id ? { ...t, status, borrowStatus: borrowStatus ?? t.borrowStatus } : t
    );
    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.patch('/api/transactions/:id/return-check', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });
    if (!isParticipant(tx, user)) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    const updates = req.body || {};
    campusState.transactions = campusState.transactions.map((t) =>
      t.id === tx.id
        ? {
            ...t,
            ...(updates.handoverPhoto !== undefined ? { handoverPhoto: updates.handoverPhoto } : {}),
            ...(updates.returnPhoto !== undefined ? { returnPhoto: updates.returnPhoto } : {}),
            ...(updates.aiReturnCheck !== undefined ? { aiReturnCheck: updates.aiReturnCheck } : {}),
          }
        : t
    );
    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/transactions/:id/damage-fine', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });
    const isSeller = tx.sellerId === user.id || tx.sellerEmail?.toLowerCase() === user.email.toLowerCase();
    if (!isSeller) {
      return res.status(403).json({ ok: false, error: 'Only the resource owner can charge a return damage fine.' });
    }
    const fineAmount = Math.round(Number(req.body?.fineAmount));
    if (!Number.isFinite(fineAmount) || fineAmount <= 0) {
      return res.status(400).json({ ok: false, error: 'Damage fine amount must be greater than ₹0.' });
    }
    const damageNote = String(req.body?.damageNote || '').trim() || 'Resource returned with damages to the owner.';

    campusState.transactions = campusState.transactions.map((t) =>
      t.id === tx.id
        ? {
            ...t,
            borrowStatus: 'Returned',
            damageReported: true,
            damageNote,
            damageFineAmount: fineAmount,
            damageFineStatus: 'Fine Charged',
            status: `Returned with Damage · Fine ₹${fineAmount} Due to Owner`,
          }
        : t
    );

    pushNotification(
      `Damage fine of ₹${fineAmount} charged on "${tx.resourceName}" — please settle mutually with ${user.name}.`,
      tx.buyerEmail
    );
    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  // --- Private Mediation Hub Endpoints (Buyer & Seller Only) ---
  app.post('/api/mediations/initiate', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const transactionId = String(req.body?.transactionId || '');
    const tx = campusState.transactions.find((t) => t.id === transactionId);
    if (!tx) {
      return res.status(404).json({ ok: false, error: 'Rental/Borrow transaction not found.' });
    }
    if (!isParticipant(tx, user)) {
      return res.status(403).json({ ok: false, error: 'Only the buyer and seller can open a private mediation chat.' });
    }

    const existing = campusState.mediationCases.find((m) => m.transactionId === transactionId);
    if (existing) {
      return res.json({ ok: true, mediationCase: existing, state: buildScopedStateForUser(user) });
    }

    const resItem = campusState.resources.find((r) => r.id === tx.resourceId);
    const initialValue = resItem?.originalPrice || resItem?.price || tx.amount || 500;
    const newCase: MediationCase = {
      id: `med-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      transactionId: tx.id,
      resourceId: tx.resourceId,
      resourceName: tx.resourceName,
      resourceCategory: resItem?.category || 'General',
      initialValue,
      buyerId: tx.buyerId,
      buyerEmail: tx.buyerEmail || '',
      buyerName: tx.buyerName || 'Buyer',
      sellerId: tx.sellerId,
      sellerEmail: tx.sellerEmail || '',
      sellerName: tx.sellerName || tx.counterpartName,
      status: 'Open',
      messages: [
        {
          id: `mm-${Date.now()}`,
          senderEmail: user.email,
          senderName: 'Mediation Hub',
          senderRole: 'system',
          text: `Private damage settlement room opened by ${user.name}. Use the Fine Calculator to propose fair compensation and settle directly between buyer and owner.`,
          timestamp: nowStamp(),
        },
      ],
      createdAt: nowStamp(),
      updatedAt: nowStamp(),
    };

    campusState.mediationCases = [newCase, ...campusState.mediationCases];
    const counterpartEmail =
      user.email.toLowerCase() === newCase.buyerEmail.toLowerCase() ? newCase.sellerEmail : newCase.buyerEmail;
    pushNotification(
      `${user.name} opened a private Mediation Hub chat for "${tx.resourceName}".`,
      counterpartEmail
    );
    persistState();
    broadcastUpdate('mediation', [newCase.buyerEmail, newCase.sellerEmail]);
    return res.json({ ok: true, mediationCase: newCase, state: buildScopedStateForUser(user) });
  });

  app.post('/api/mediations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const mc = campusState.mediationCases.find((m) => m.id === req.params.id);
    if (!mc) return res.status(404).json({ ok: false, error: 'Mediation room not found.' });
    if (!isParticipant(mc, user)) {
      return res.status(403).json({ ok: false, error: 'Private chat restricted to buyer and seller only.' });
    }

    const text = String(req.body?.text || '').trim();
    const suggestedFineAmount =
      req.body?.suggestedFineAmount !== undefined ? Number(req.body.suggestedFineAmount) : undefined;
    if (!text) {
      return res.status(400).json({ ok: false, error: 'Please enter a message.' });
    }

    const isBuyer = mc.buyerId === user.id || mc.buyerEmail.toLowerCase() === user.email.toLowerCase();
    const msgEntry = {
      id: `mm-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      senderEmail: user.email,
      senderName: user.name,
      senderRole: (isBuyer ? 'buyer' : 'seller') as 'buyer' | 'seller',
      text,
      ...(suggestedFineAmount !== undefined && Number.isFinite(suggestedFineAmount) && suggestedFineAmount >= 0
        ? { suggestedFineAmount: Math.round(suggestedFineAmount) }
        : {}),
      timestamp: nowStamp(),
    };

    const updated: MediationCase = {
      ...mc,
      ...(msgEntry.suggestedFineAmount !== undefined
        ? {
            status: 'Proposed',
            proposedFineAmount: msgEntry.suggestedFineAmount,
            proposedByEmail: user.email,
          }
        : {}),
      messages: [...mc.messages, msgEntry],
      updatedAt: nowStamp(),
    };

    campusState.mediationCases = campusState.mediationCases.map((m) => (m.id === mc.id ? updated : m));
    const counterpartEmail = isBuyer ? mc.sellerEmail : mc.buyerEmail;
    pushNotification(
      `New Mediation Hub message from ${user.name} on "${mc.resourceName}".`,
      counterpartEmail
    );
    persistState();
    broadcastUpdate('mediation', [mc.buyerEmail, mc.sellerEmail]);
    return res.json({ ok: true, mediationCase: updated, state: buildScopedStateForUser(user) });
  });

  app.post('/api/mediations/:id/accept-fine', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const mc = campusState.mediationCases.find((m) => m.id === req.params.id);
    if (!mc) return res.status(404).json({ ok: false, error: 'Mediation room not found.' });
    if (!isParticipant(mc, user)) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    const agreedFine = Math.round(Number(req.body?.amount ?? mc.proposedFineAmount ?? 0));
    if (!Number.isFinite(agreedFine) || agreedFine < 0) {
      return res.status(400).json({ ok: false, error: 'Invalid settlement amount.' });
    }

    const updated: MediationCase = {
      ...mc,
      status: agreedFine === 0 ? 'Paid' : 'Agreed',
      agreedFineAmount: agreedFine,
      messages: [
        ...mc.messages,
        {
          id: `mm-${Date.now()}`,
          senderEmail: user.email,
          senderName: user.name,
          senderRole: 'system',
          text:
            agreedFine === 0
              ? `${user.name} confirmed ₹0 mutual settlement (no compensation needed).`
              : `${user.name} agreed to the mutual settlement fine of ₹${agreedFine}.`,
          suggestedFineAmount: agreedFine,
          timestamp: nowStamp(),
        },
      ],
      updatedAt: nowStamp(),
    };

    campusState.mediationCases = campusState.mediationCases.map((m) => (m.id === mc.id ? updated : m));
    campusState.transactions = campusState.transactions.map((t) =>
      t.id === mc.transactionId
        ? {
            ...t,
            borrowStatus: 'Returned',
            damageReported: agreedFine > 0,
            damageNote: `Mutually agreed via Mediation Hub (₹${agreedFine})`,
            damageFineAmount: agreedFine,
            damageFineStatus: agreedFine === 0 ? 'None' : 'Fine Charged',
            status:
              agreedFine === 0
                ? 'Returned Clean (Settled ₹0 via Mediation Hub)'
                : `Mediation Agreed · Fine ₹${agreedFine} Due to Owner`,
          }
        : t
    );

    const counterpartEmail =
      mc.buyerEmail.toLowerCase() === user.email.toLowerCase() ? mc.sellerEmail : mc.buyerEmail;
    pushNotification(
      `Mutual settlement agreed at ₹${agreedFine} in Mediation Hub for "${mc.resourceName}".`,
      counterpartEmail
    );
    persistState();
    broadcastUpdate('mediation', [mc.buyerEmail, mc.sellerEmail]);
    return res.json({ ok: true, mediationCase: updated, state: buildScopedStateForUser(user) });
  });

  // --- Requests, Community, Search Logs, Notifications, Admin Actions ---
  app.post('/api/requests', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const description = String(body.description || '').trim();
    if (!title || !description) {
      return res.status(400).json({ ok: false, error: 'Title and description are required.' });
    }
    const budget = Math.max(0, Math.round(Number(body.budget) || 0));
    const newReq: ResourceRequest = {
      id: `req-${Date.now()}`,
      title,
      description,
      category: String(body.category || campusState.categories[0]),
      department: body.department || user.department,
      academicYear: body.academicYear || user.academicYear,
      budget,
      condition: String(body.condition || 'Good'),
      urgency: body.urgency || 'Urgent',
      requesterName: user.name,
      createdAt: new Date().toISOString().slice(0, 10),
      responses: 0,
    };
    campusState.requests = [newReq, ...campusState.requests];
    persistState();
    broadcastUpdate('requests');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/requests/:id/respond', requireAuth, (req: AuthedRequest, res) => {
    campusState.requests = campusState.requests.map((r) =>
      r.id === req.params.id ? { ...r, responses: r.responses + 1 } : r
    );
    persistState();
    broadcastUpdate('requests');
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  app.post('/api/posts', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!title || !body) {
      return res.status(400).json({ ok: false, error: 'Title and post body are required.' });
    }
    const newPost: CommunityPost = {
      id: `post-${Date.now()}`,
      author: user.name,
      department: user.department,
      channel: String(req.body?.channel || 'General Campus'),
      type: String(req.body?.type || 'Tip'),
      title,
      body,
      likes: 1,
      comments: [],
      createdAt: 'Just now',
    };
    campusState.posts = [newPost, ...campusState.posts];
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/posts/:id/like', requireAuth, (req: AuthedRequest, res) => {
    campusState.posts = campusState.posts.map((p) => (p.id === req.params.id ? { ...p, likes: p.likes + 1 } : p));
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  app.post('/api/posts/:id/comment', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'Comment text is required.' });
    campusState.posts = campusState.posts.map((p) =>
      p.id === req.params.id
        ? {
            ...p,
            comments: [
              ...p.comments,
              { id: `c-${Date.now()}`, author: `${user.name} (${user.department})`, text },
            ],
          }
        : p
    );
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/messages', requireAuth, (req: AuthedRequest, res) => {
    const withName = String(req.body?.withName || '').trim();
    const text = String(req.body?.text || '').trim();
    if (!withName || !text) return res.status(400).json({ ok: false, error: 'Message text is required.' });
    campusState.messages = [
      ...campusState.messages,
      { id: `msg-${Date.now()}`, withName, text, sender: 'me' as const, time: 'Now' },
    ].slice(-200);
    persistState();
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  app.post('/api/search-logs', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const query = String(req.body?.query || '').trim();
    const department = String(req.body?.department || 'All');
    const category = String(req.body?.category || 'All');
    if (!query && department === 'All' && category === 'All') {
      return res.json({ ok: true });
    }
    campusState.searchLogs = [
      {
        id: `srch-${Date.now()}`,
        userName: user.name,
        userEmail: user.email,
        query: query || `[Filter] Dept: ${department}, Cat: ${category}`,
        department,
        category,
        timestamp: nowStamp(),
      },
      ...campusState.searchLogs,
    ].slice(0, 150);
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/notifications/read', requireAuth, (req: AuthedRequest, res) => {
    const uEmail = req.authUser!.email.toLowerCase();
    campusState.notifications = campusState.notifications.map((n) =>
      !n.recipientEmail || n.recipientEmail.toLowerCase() === uEmail ? { ...n, unread: false } : n
    );
    persistState();
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  app.post('/api/reports', requireAuth, (req: AuthedRequest, res) => {
    const target = String(req.body?.target || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (!target || !reason) return res.status(400).json({ ok: false, error: 'Target and reason required.' });
    campusState.reports = [{ id: `rep-${Date.now()}`, target, reason, status: 'Open' }, ...campusState.reports];
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/reports/:id/resolve', requireAdmin, (_req: AuthedRequest, res) => {
    campusState.reports = campusState.reports.map((r) =>
      r.id === _req.params.id ? { ...r, status: 'Resolved' } : r
    );
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/categories', requireAdmin, (req: AuthedRequest, res) => {
    const trimmed = String(req.body?.name || '').trim();
    if (!trimmed) return res.status(400).json({ ok: false, error: 'Category name is required.' });
    if (!campusState.categories.includes(trimmed)) {
      campusState.categories = [...campusState.categories, trimmed];
      persistState();
      broadcastUpdate('categories');
    }
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  app.post('/api/announcement', requireAdmin, (req: AuthedRequest, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'Announcement text is required.' });
    campusState.announcement = text;
    persistState();
    broadcastUpdate('announcement');
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  // --- AI Routes (Server-side Gemini API) ---
  // 1. AI Smart Resource Matching across all 10 PSG iTech departments
  app.post('/api/ai/smart-match', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const query = String(req.body?.query || '').trim();
      const userDept = String(req.body?.department || req.authUser?.department || 'All');
      const userYear = String(req.body?.academicYear || req.authUser?.academicYear || 'All');

      if (!query) {
        return res.status(400).json({ ok: false, error: 'Please describe what academic or lab resource you need.' });
      }

      const availableItems = campusState.resources
        .filter((r) => r.status !== 'Sold')
        .slice(0, 60)
        .map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          category: r.category,
          department: r.department,
          academicYear: r.academicYear,
          action: r.action,
          price: r.price,
          condition: r.condition,
          tags: r.tags || [],
        }));

      const deptSummary = DEPARTMENTS.map((d) => `${d.code}: ${d.name}`).join('; ');
      const ai = getGeminiClient();

      const response = await withGeminiRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            `Student Need: "${query}"`,
            `Student Department: ${userDept}, Academic Year: ${userYear}`,
            `PSG iTech Departments: ${deptSummary}`,
            `Available Campus Listings JSON: ${JSON.stringify(availableItems)}`,
            'Rank up to 5 best matching resource IDs from the Available Campus Listings JSON, including useful cross-department matches (e.g. ECE/EEE/RAI/ICE/CSE sensor or calculator overlap). Explain concisely why each matches and provide one practical campus tip.',
          ].join('\n\n'),
          config: {
            systemInstruction:
              'You are the AI Smart Resource Matcher for PSG iTech RE:SOURCE. Return strictly valid JSON matching the schema. Only return resourceId values that exist in the provided listings.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: { type: Type.STRING },
                matches: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      resourceId: { type: Type.STRING },
                      matchScore: { type: Type.NUMBER },
                      reason: { type: Type.STRING },
                      crossDeptHighlight: { type: Type.STRING },
                    },
                    required: ['resourceId', 'matchScore', 'reason', 'crossDeptHighlight'],
                  },
                },
              },
              required: ['summary', 'matches'],
            },
          },
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        summary?: string;
        matches?: Array<{
          resourceId: string;
          matchScore: number;
          reason: string;
          crossDeptHighlight: string;
        }>;
      };

      const validIds = new Set(availableItems.map((item) => item.id));
      const cleanMatches = (parsed.matches || []).filter((m) => validIds.has(m.resourceId));

      return res.json({
        ok: true,
        summary: parsed.summary || 'AI matched relevant resources across PSG iTech departments.',
        matches: cleanMatches,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Smart Matching failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // 2. AI Image Recognition when user uploads a resource photo
  app.post('/api/ai/recognize-image', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const imageInput = String(req.body?.imageBase64 || '');
      const fallbackMime = String(req.body?.mimeType || 'image/jpeg');
      const allowedCategories =
        Array.isArray(req.body?.categories) && req.body.categories.length > 0
          ? (req.body.categories as string[])
          : campusState.categories;

      const parsedImage = parseDataUrlOrLocalAsset(imageInput, __dirname, fallbackMime);
      if (!parsedImage) {
        return res.status(400).json({ ok: false, error: 'Please upload a valid photo first for AI image recognition.' });
      }

      const deptCodes = DEPARTMENTS.map((d) => d.code);
      const ai = getGeminiClient();

      const response = await withGeminiRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: parsedImage.mimeType,
                  data: parsedImage.data,
                },
              },
              {
                text: [
                  'Identify this academic, laboratory, engineering, or campus student resource from the uploaded image.',
                  `Pick the closest category from: ${JSON.stringify(allowedCategories)}`,
                  `Pick the best matching PSG iTech department code from: ${JSON.stringify(deptCodes)}`,
                  'Estimate realistic Indian college student MRP in INR (estimatedMrp) and affordable student resale price in INR (suggestedResalePrice, around 45-60% of MRP).',
                  'Assess visible physical condition as "Like New", "Good", or "Usable" and note any visible accessories or wear.',
                ].join('\n'),
              },
            ],
          },
          config: {
            systemInstruction:
              'You are an engineering equipment & campus resource recognition specialist for PSG iTech. Return strictly valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                category: { type: Type.STRING },
                condition: { type: Type.STRING },
                department: { type: Type.STRING },
                description: { type: Type.STRING },
                estimatedMrp: { type: Type.NUMBER },
                suggestedResalePrice: { type: Type.NUMBER },
                detectedItems: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                conditionNotes: { type: Type.STRING },
              },
              required: [
                'name',
                'category',
                'condition',
                'department',
                'description',
                'estimatedMrp',
                'suggestedResalePrice',
                'detectedItems',
                'conditionNotes',
              ],
            },
          },
        })
      );

      const result = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      const validCondition =
        result.condition === 'Like New' || result.condition === 'Good' || result.condition === 'Usable'
          ? result.condition
          : 'Good';
      const validCategory = allowedCategories.includes(String(result.category))
        ? String(result.category)
        : allowedCategories[0];
      const validDept = deptCodes.includes(String(result.department) as (typeof deptCodes)[number])
        ? String(result.department)
        : 'CSE';

      return res.json({
        ok: true,
        recognition: {
          name: String(result.name || 'Campus Academic Resource'),
          category: validCategory,
          condition: validCondition,
          department: validDept,
          description: String(result.description || ''),
          estimatedMrp: Math.max(50, Math.round(Number(result.estimatedMrp) || 1000)),
          suggestedResalePrice: Math.max(0, Math.round(Number(result.suggestedResalePrice) || 500)),
          detectedItems: Array.isArray(result.detectedItems) ? result.detectedItems.map(String).slice(0, 8) : [],
          conditionNotes: String(result.conditionNotes || 'Inspected from uploaded image.'),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Image Recognition failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // 3. AI Smart Borrowing & Returning Verification (Handover Photo vs Returned Photo)
  app.post('/api/ai/compare-return', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const resourceName = String(req.body?.resourceName || 'Borrowed / Rented Resource');
      const handoverNotes = String(req.body?.handoverNotes || '');
      const originalInput = String(req.body?.originalImage || '');
      const returnInput = String(req.body?.returnImage || '');

      const originalImg = parseDataUrlOrLocalAsset(originalInput, __dirname);
      const returnImg = parseDataUrlOrLocalAsset(returnInput, __dirname);

      if (!originalImg || !returnImg) {
        return res.status(400).json({
          ok: false,
          error: 'Please provide both the Seller Handover photo and the Buyer Return photo for AI verification.',
        });
      }

      const ai = getGeminiClient();

      const response = await withGeminiRetry(() =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: {
            parts: [
              { text: `Image 1 — Seller's Original Handover Photo of "${resourceName}":` },
              {
                inlineData: {
                  mimeType: originalImg.mimeType,
                  data: originalImg.data,
                },
              },
              { text: `Image 2 — Buyer's Returned Photo of "${resourceName}":` },
              {
                inlineData: {
                  mimeType: returnImg.mimeType,
                  data: returnImg.data,
                },
              },
              {
                text: [
                  `Original handover notes: ${handoverNotes || 'Standard working campus condition.'}`,
                  'Compare Image 1 (as the seller gave it) and Image 2 (as the buyer is returning it).',
                  'Determine whether the product is being returned in the same condition as the seller gave it to the buyer, or if there are scratches, cracks, broken parts, missing components, or physical differences.',
                  'Reminder: If any damage occurred, buyer and seller contact each other directly to make deals and fines mutually between themselves; the website and creators are not responsible for disputes.',
                ].join('\n'),
              },
            ],
          },
          config: {
            systemInstruction:
              'You are an AI Return Condition Inspector for PSG iTech RE:SOURCE. Compare the seller handover photo and buyer return photo objectively and return strictly valid JSON matching the schema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                returnedAsGiven: { type: Type.BOOLEAN },
                verdict: { type: Type.STRING },
                similarityScore: { type: Type.NUMBER },
                findings: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                summary: { type: Type.STRING },
                suggestedMutualFineRange: { type: Type.STRING },
              },
              required: [
                'returnedAsGiven',
                'verdict',
                'similarityScore',
                'findings',
                'summary',
                'suggestedMutualFineRange',
              ],
            },
          },
        })
      );

      const parsed = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      const returnedAsGiven = Boolean(parsed.returnedAsGiven);
      const rawVerdict = String(parsed.verdict || '');
      const verdict =
        rawVerdict === 'Matches Original Condition' ||
        rawVerdict === 'Minor Wear / Check Needed' ||
        rawVerdict === 'Damage or Missing Parts Detected'
          ? rawVerdict
          : returnedAsGiven
          ? 'Matches Original Condition'
          : 'Damage or Missing Parts Detected';

      return res.json({
        ok: true,
        report: {
          returnedAsGiven,
          verdict,
          similarityScore: Math.max(0, Math.min(100, Math.round(Number(parsed.similarityScore) || 0))),
          findings: Array.isArray(parsed.findings) ? parsed.findings.map(String).slice(0, 6) : [],
          summary: String(parsed.summary || ''),
          suggestedMutualFineRange: String(
            parsed.suggestedMutualFineRange ||
              (returnedAsGiven ? '₹0 (No damage)' : 'Mutually agreed between buyer & seller')
          ),
          checkedAt: nowStamp(),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Return Inspection failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // 4. Multi-Turn Gemini Campus Chatbot (Campus Advisor + Fast Helper)
  app.post('/api/ai/chat', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const message = String(req.body?.message || '').trim();
      const roleId = req.body?.roleId === 'fast' ? 'fast' : 'advisor';
      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];

      if (!message) {
        return res.status(400).json({ ok: false, error: 'Please enter a message to send to the assistant.' });
      }

      const model = roleId === 'fast' ? 'gemini-3.1-flash-lite' : GEMINI_MODEL;

      const availableCatalog = campusState.resources
        .filter((r) => r.status === 'Available')
        .slice(0, 30)
        .map((r) => ({
          name: r.name,
          category: r.category,
          department: r.department,
          action: r.action,
          price: r.price,
          rentPeriodUnit: r.rentPeriodUnit || 'week',
          condition: r.condition,
          seller: r.sellerName,
        }));

      const rolePersona =
        roleId === 'fast'
          ? 'You are the RE:SOURCE Fast Campus Helper for PSG Institute of Technology and Applied Research (PSG iTech). Keep answers crisp, direct, and under 120 words unless step-by-step details are requested.'
          : 'You are the RE:SOURCE Campus Resource Advisor for PSG Institute of Technology and Applied Research (PSG iTech). Give thoughtful, practical academic kit, textbook, rental, and department-matched recommendations tailored to the student.';

      const systemInstruction = [
        rolePersona,
        `Platform Policy: Exclusive to @psgitech.ac.in students across 10 departments (${DEPARTMENTS.map((d) => d.code).join(', ')}).`,
        'Rental & Damage Policy: All rentals, borrows, returns, and any damage or missing-part fines are settled mutually and directly between the buyer/borrower and seller/owner using the Mediation Hub and Fine Calculator. Users must resolve disputes directly with each other and must NOT complain to the website or website creators.',
        'Useful Platform Pages: Marketplace (/marketplace), Upload & AI Image Recognition (/upload), Rent & Borrow + AI Return Check & Mediation Hub (/borrow), Exchange (/exchange), Donate (/donate), and Three.js 3D Kit Condition Lab (/3d-inspector).',
        `Current Signed-In Student: Name=${user.name}, Department=${user.department}, Year=${user.academicYear}.`,
        `Live Available Campus Listings (${availableCatalog.length} shown): ${JSON.stringify(availableCatalog)}`,
        'Be honest: only recommend items that exist in the live catalog above when quoting exact prices or sellers, and clearly distinguish general advice from live catalog items.',
      ].join('\n\n');

      const sanitizedHistory: Array<{ role: 'user' | 'model'; text: string }> = rawHistory.filter(
        (entry: unknown): entry is { role: 'user' | 'model'; text: string } =>
          Boolean(entry) &&
          typeof entry === 'object' &&
          ((entry as { role?: unknown }).role === 'user' || (entry as { role?: unknown }).role === 'model') &&
          typeof (entry as { text?: unknown }).text === 'string' &&
          (entry as { text: string }).text.trim().length > 0
      );

      const mappedHistory = sanitizedHistory.slice(-16).map((entry) => ({
        role: entry.role,
        parts: [{ text: entry.text.trim() }],
      }));

      const ai = getGeminiClient();
      const response = await withGeminiRetry(async () => {
        const chat = ai.chats.create({
          model,
          history: mappedHistory,
          config: {
            systemInstruction,
          },
        });
        return chat.sendMessage({ message });
      });

      const reply = (response.text ?? '').trim();
      if (!reply) {
        return res.status(502).json({ ok: false, error: 'Gemini returned an empty reply. Please try again.' });
      }

      return res.json({
        ok: true,
        reply,
        model,
        roleId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Chat failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // API 404 fallback so unknown /api/* calls never silently return index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  // Express error middleware (e.g. invalid JSON body or unexpected middleware error)
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;
    const msg = err instanceof Error ? err.message : 'Internal server error';
    console.error(`[RE:SOURCE] Express error on ${req.method} ${req.originalUrl}:`, msg);
    return res.status(status).json({ ok: false, error: msg });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr =
      process.env.DISABLE_HMR === 'true' || Boolean(process.env.NG_ALLOWED_HOSTS) || Boolean(process.env.K_SERVICE);
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, ws: false } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexHtmlPath)) {
        return res.sendFile(indexHtmlPath);
      }
      return res
        .status(503)
        .send('Application build not found. Please run "npm run build" before starting in production mode.');
    });
  }

  const cli = parseCliArgs(process.argv.slice(2));
  const port = cli.port || Number(process.env.PORT) || 3000;
  const host = cli.host || '0.0.0.0';

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[RE:SOURCE] HTTP server error on ${host}:${port}:`, err.message);
    if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
      process.exit(1);
    }
  });

  server.listen(port, host, () => {
    console.log(`RE:SOURCE PSG iTech server running on http://${host}:${port}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[RE:SOURCE] Unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[RE:SOURCE] Uncaught exception:', err);
});

startServer().catch((err) => {
  console.error('[RE:SOURCE] Fatal server startup error:', err);
  process.exit(1);
});
