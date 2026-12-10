import crypto from 'crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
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
  MAIN_CREATOR,
  MAIN_CREATOR_EMAILS,
} from '../data/mockData.ts';
import type {
  ActiveSessionInfo,
  ActivityActionType,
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
  SiteActivityEvent,
  StudentUser,
  VisitorLog,
} from '../types/index.ts';
import {
  ALLOWED_PORT_CATALOG,
  TargetSecurityError,
  checkProbeRateLimit,
  deleteUserTestHistory,
  getAdminOverview,
  getDashboardSummaryForUser,
  logSecurityEvent,
  runDnsPerformance,
  runDnsResolution,
  runFirewallDiagnostic,
  saveUserTestHistory,
  syncDiagnosticsFromKv,
  updateAdminConfig,
} from './networkDiagnostics.ts';
import {
  flushRemoteKvWrites,
  hasRemoteKv,
  hdelRemoteField,
  hgetAllRemoteJsonWithStatus,
  hsetRemoteField,
  isServerlessRuntime,
  loadRemoteJsonWithStatus,
  resolveDataDir,
  saveRemoteJsonNow,
  scheduleRemoteJsonSave,
} from './kvStore.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';
export const SESSION_COOKIE_NAME = 'resource_session';
const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes idle timeout
const TOKEN_ENVELOPE_TTL_MS = 12 * 60 * 60 * 1000; // 12h max cryptographic envelope; idle timeout enforced by StoredSession & revokedTokens
const ONLINE_WINDOW_MS = 90 * 1000; // 90 seconds active heartbeat window
const HANDOVER_48H_MS = 48 * 60 * 60 * 1000;
const CAMPUS_KV_KEY = 'resource:campus-state:v1';
const ACCOUNTS_KV_KEY = 'resource:accounts:v1';
const ACCOUNTS_HASH_KEY = 'resource:accounts:hash:v1';
const MAX_ACTIVITY_EVENTS = 5000;

interface StoredSession extends ActiveSessionInfo {
  tokenHash: string;
  expiresAt: number;
}

interface PasswordResetRecord {
  codeHash: string;
  expiresAt: number;
  attempts: number;
  requestedAt?: string;
  adminCode?: string;
}

interface CampusState {
  registeredAccounts: RegisteredAccount[];
  sessions: StoredSession[];
  revokedTokens: Array<{ tokenHash: string; expiresAt: number }>;
  loginEvents: LoginEvent[];
  activityLogs: SiteActivityEvent[];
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

interface SignedTokenPayload {
  v: 2;
  sid: string;
  uid: string;
  email: string;
  name: string;
  regNo: string;
  department: StudentUser['department'];
  academicYear: StudentUser['academicYear'];
  semester: StudentUser['semester'];
  phone: string;
  whatsapp: string;
  role: 'student' | 'admin';
  exp: number;
}

const DATA_DIR = resolveDataDir();
const STATE_FILE = path.join(DATA_DIR, 'campus-state.json');

const DEFAULT_ANNOUNCEMENT =
  'Exclusively for PSG Institute of Technology and Applied Research (@psgitech.ac.in) · Announcement: Online Payment is Coming Soon! · Cash on Campus Handover & Mutual Deal · Direct Phone & WhatsApp Contact.';

// Shared HMAC secret across Vercel serverless instances (falls back deterministically to server KV token hash when SESSION_SECRET is unset)
const gSecretHolder = globalThis as typeof globalThis & { __resourceSessionHmacSecret?: string };
function getSessionSecret(): string {
  const configured = (process.env.SESSION_SECRET || '').trim();
  if (configured) return configured;
  const kvToken = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (kvToken) {
    return crypto.createHmac('sha256', 're-source-session-hmac-v2').update(kvToken).digest('hex');
  }
  if (!gSecretHolder.__resourceSessionHmacSecret) {
    gSecretHolder.__resourceSessionHmacSecret = crypto.randomBytes(32).toString('hex');
  }
  return gSecretHolder.__resourceSessionHmacSecret;
}

const revokedTokenHashes = new Set<string>();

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

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function safeTimingEqualHex(aHex: string, bHex: string): boolean {
  try {
    const a = Buffer.from(aHex, 'hex');
    const b = Buffer.from(bHex, 'hex');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function issueSignedSessionToken(user: StudentUser, sessionId: string, expiresAt: number): string {
  const payload: SignedTokenPayload = {
    v: 2,
    sid: sessionId,
    uid: user.id,
    email: user.email,
    name: user.name,
    regNo: user.regNo,
    department: user.department,
    academicYear: user.academicYear,
    semester: user.semester,
    phone: user.phone || '',
    whatsapp: user.whatsapp || '',
    role: isMainCreatorEmail(user.email) ? 'admin' : 'student',
    exp: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('hex');
  return `v2.${encoded}.${sig}`;
}

function verifySignedSessionToken(token: string): SignedTokenPayload | null {
  if (!token.startsWith('v2.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('hex');
  if (!safeTimingEqualHex(sig, expectedSig)) return null;

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as SignedTokenPayload;
    if (!decoded || decoded.v !== 2 || !decoded.email || !isPsgCollegeEmail(decoded.email)) {
      return null;
    }
    if (typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

function nowStamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 16);
}

function createDefaultState(): CampusState {
  return {
    registeredAccounts: [],
    sessions: [],
    revokedTokens: [],
    loginEvents: [],
    activityLogs: [],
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

function sanitizeParsedState(parsed: Partial<CampusState>): { state: CampusState; migrated: boolean } {
  const base = createDefaultState();
  let migrated = false;

  const rawAccounts = Array.isArray(parsed.registeredAccounts) ? parsed.registeredAccounts : [];
  const registeredAccounts: RegisteredAccount[] = rawAccounts.map((acc) => {
    const cleanEmail = String(acc.email || '').trim().toLowerCase();
    const role = isMainCreatorEmail(cleanEmail) ? 'admin' : 'student';
    const isBanned = isMainCreatorEmail(cleanEmail) ? false : Boolean(acc.banned);
    const { password: legacyPassword, payoutAccount: _legacyPayout, ...rest } = acc as RegisteredAccount & {
      payoutAccount?: unknown;
    };
    if (_legacyPayout !== undefined) {
      migrated = true;
    }
    if (legacyPassword && !acc.passwordHash) {
      migrated = true;
      const hashed = hashPassword(legacyPassword);
      return { ...rest, email: cleanEmail, role, banned: isBanned, passwordHash: hashed };
    }
    if (legacyPassword) {
      migrated = true;
      return { ...rest, email: cleanEmail, role, banned: isBanned };
    }
    return { ...rest, email: cleanEmail, role, banned: isBanned };
  });

  const rawResources = Array.isArray(parsed.resources) ? parsed.resources : base.resources;
  const resources: ResourceItem[] = rawResources.map((r) => {
    const legacy = r as ResourceItem & {
      sellerPaymentQr?: unknown;
      sellerUpiId?: unknown;
      sellerQrConfigured?: unknown;
    };
    if (
      legacy.sellerPaymentQr !== undefined ||
      legacy.sellerUpiId !== undefined ||
      legacy.sellerQrConfigured !== undefined
    ) {
      migrated = true;
      const {
        sellerPaymentQr: _q,
        sellerUpiId: _u,
        sellerQrConfigured: _c,
        ...cleanRes
      } = legacy;
      return cleanRes;
    }
    return r;
  });

  const rawOrders = Array.isArray(parsed.paymentOrders) ? parsed.paymentOrders : [];
  const paymentOrders: PaymentOrder[] = rawOrders
    .filter((o) => o && (o.gateway as string) === 'campus_handover')
    .map((o) => ({
      ...o,
      gateway: 'campus_handover' as const,
      status: o.status === 'Cancelled' ? ('Cancelled' as const) : ('Campus Handover' as const),
      settlementMode: 'campus_handover' as const,
      settlementStatus: o.settlementStatus === 'Cancelled' ? ('Cancelled' as const) : ('Campus Handover' as const),
    }));

  const rawTxs = Array.isArray(parsed.transactions) ? parsed.transactions : [];
  const transactions = rawTxs.map((t) => {
    const cleanStatus =
      t.paymentStatus === 'Cancelled'
        ? ('Cancelled' as const)
        : t.paymentStatus
        ? ('Campus Handover' as const)
        : undefined;
    return {
      ...t,
      ...(cleanStatus ? { paymentStatus: cleanStatus, settlementStatus: cleanStatus, settlementMode: 'campus_handover' as const } : {}),
    };
  });

  const rawAnnouncement = typeof parsed.announcement === 'string' ? parsed.announcement : '';
  const hasLegacyOnlinePayText = /upi|gpay|phonepe|paytm|qr\b|razorpay/i.test(rawAnnouncement);
  if (hasLegacyOnlinePayText) migrated = true;
  const announcement = !rawAnnouncement || hasLegacyOnlinePayText ? base.announcement : rawAnnouncement;

  const rawSessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
  const sessions: StoredSession[] = rawSessions.map((s) => ({
    ...s,
    lastHeartbeatAt: typeof s.lastHeartbeatAt === 'number' ? s.lastHeartbeatAt : s.lastActiveAt,
  }));

  const state: CampusState = {
    ...base,
    ...parsed,
    registeredAccounts,
    sessions,
    revokedTokens: Array.isArray(parsed.revokedTokens) ? parsed.revokedTokens.slice(0, 500) : [],
    loginEvents: Array.isArray(parsed.loginEvents) ? parsed.loginEvents.slice(0, MAX_ACTIVITY_EVENTS) : [],
    activityLogs: Array.isArray(parsed.activityLogs) ? parsed.activityLogs.slice(0, MAX_ACTIVITY_EVENTS) : [],
    passwordResets:
      parsed.passwordResets && typeof parsed.passwordResets === 'object' ? parsed.passwordResets : {},
    visitLogs: Array.isArray(parsed.visitLogs) ? parsed.visitLogs : [],
    resources,
    requests: Array.isArray(parsed.requests) ? parsed.requests : base.requests,
    posts: Array.isArray(parsed.posts) ? parsed.posts : base.posts,
    categories:
      Array.isArray(parsed.categories) && parsed.categories.length > 0 ? parsed.categories : base.categories,
    transactions,
    negotiations: Array.isArray(parsed.negotiations) ? parsed.negotiations : [],
    paymentOrders,
    mediationCases: Array.isArray(parsed.mediationCases) ? parsed.mediationCases : [],
    searchLogs: Array.isArray(parsed.searchLogs) ? parsed.searchLogs : [],
    messages: Array.isArray(parsed.messages) ? parsed.messages : [],
    notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    reports: Array.isArray(parsed.reports) ? parsed.reports : [],
    announcement,
  };

  return { state, migrated };
}

function loadStateFromDisk(): CampusState {
  const base = createDefaultState();
  // Never rely on /tmp or local files on Vercel/serverless instances
  if (isServerlessRuntime()) {
    return base;
  }
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CampusState>;
      const { state, migrated } = sanitizeParsedState(parsed);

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
let lastCampusKvSyncAt = 0;

function mergeRegisteredAccounts(lists: Array<RegisteredAccount[] | null | undefined>): RegisteredAccount[] {
  const byEmail = new Map<string, RegisteredAccount>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const acc of list) {
      if (!acc || !acc.email) continue;
      const cleanEmail = String(acc.email).trim().toLowerCase();
      if (!cleanEmail) continue;
      const existing = byEmail.get(cleanEmail);
      const isMain = isMainCreatorEmail(cleanEmail);
      const normalized: RegisteredAccount = {
        ...acc,
        email: cleanEmail,
        role: isMain ? 'admin' : 'student',
        banned: isMain ? false : Boolean(acc.banned),
      };
      if (!existing) {
        byEmail.set(cleanEmail, normalized);
      } else {
        byEmail.set(cleanEmail, {
          ...existing,
          ...normalized,
          passwordHash: normalized.passwordHash || existing.passwordHash,
          phone: normalized.phone || existing.phone,
          whatsapp: normalized.whatsapp || existing.whatsapp,
          greenPoints: Math.max(existing.greenPoints || 0, normalized.greenPoints || 0),
          role: isMain ? 'admin' : 'student',
          banned: isMain ? false : Boolean(normalized.banned),
        });
      }
    }
  }
  return Array.from(byEmail.values());
}

export async function syncCampusStateFromKv(force = false): Promise<boolean> {
  if (!hasRemoteKv()) return true;
  const now = Date.now();
  if (!force && lastCampusKvSyncAt > 0 && now - lastCampusKvSyncAt < 1200) return true;

  const [remoteRes, accountsRes, hashRes] = await Promise.all([
    loadRemoteJsonWithStatus<Partial<CampusState>>(CAMPUS_KV_KEY),
    loadRemoteJsonWithStatus<RegisteredAccount[]>(ACCOUNTS_KV_KEY),
    hgetAllRemoteJsonWithStatus<RegisteredAccount>(ACCOUNTS_HASH_KEY),
  ]);

  const anyKvOk = remoteRes.ok || accountsRes.ok || hashRes.ok;
  if (!anyKvOk) {
    return false;
  }

  lastCampusKvSyncAt = Date.now();
  const remote = remoteRes.value;
  const remoteAccountsList = accountsRes.value;
  const hashValues = hashRes.value ? Object.values(hashRes.value) : [];

  if (remote && typeof remote === 'object') {
    const nextState = sanitizeParsedState(remote).state;
    // Merge accounts strictly from KV sources so serverless memory/local files are never authoritative
    const mergedAccounts = mergeRegisteredAccounts([
      nextState.registeredAccounts,
      remoteAccountsList,
      hashValues,
    ]);
    nextState.registeredAccounts = mergedAccounts;
    // Keep non-revoked active sessions from both remote and current instance
    const revokedSet = new Set(nextState.revokedTokens.map((r) => r.tokenHash));
    for (const h of revokedTokenHashes) revokedSet.add(h);
    const sessionByHash = new Map<string, StoredSession>();
    for (const s of [...nextState.sessions, ...campusState.sessions]) {
      if (!s || !s.tokenHash || revokedSet.has(s.tokenHash) || s.expiresAt <= now) continue;
      const prev = sessionByHash.get(s.tokenHash);
      if (!prev || s.lastActiveAt > prev.lastActiveAt) {
        sessionByHash.set(s.tokenHash, s);
      }
    }
    nextState.sessions = Array.from(sessionByHash.values());
    campusState = nextState;
  } else if (accountsRes.ok || hashRes.ok) {
    campusState.registeredAccounts = mergeRegisteredAccounts([remoteAccountsList, hashValues]);
  }
  return true;
}

function writeStateToDisk() {
  if (isServerlessRuntime()) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(campusState, null, 2), 'utf-8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch (err) {
    console.warn('[RE:SOURCE] Failed to persist campus state:', err);
  }
}

function persistState() {
  scheduleRemoteJsonSave(CAMPUS_KV_KEY, campusState);
  scheduleRemoteJsonSave(ACCOUNTS_KV_KEY, campusState.registeredAccounts);
  writeStateToDisk();
}

async function persistStateNow(accountToSync?: RegisteredAccount): Promise<boolean> {
  writeStateToDisk();
  if (!hasRemoteKv()) return true;

  const [hashOk, accountsOk, stateOk] = await Promise.all([
    accountToSync
      ? hsetRemoteField(ACCOUNTS_HASH_KEY, accountToSync.email.trim().toLowerCase(), accountToSync)
      : Promise.resolve(true),
    saveRemoteJsonNow(ACCOUNTS_KV_KEY, campusState.registeredAccounts),
    saveRemoteJsonNow(CAMPUS_KV_KEY, campusState),
  ]);
  await flushRemoteKvWrites();
  return Boolean(hashOk && accountsOk && stateOk);
}

function sanitizeAccount(acc: RegisteredAccount): RegisteredAccount {
  const { password: _pw, passwordHash: _ph, ...safe } = acc;
  return { ...safe, password: '' };
}

function toSessionUser(acc: RegisteredAccount): StudentUser {
  const { password: _pw, passwordHash: _ph, createdAt: _ca, ...sessionUser } = acc;
  return {
    ...sessionUser,
    role: isMainCreatorEmail(acc.email) ? 'admin' : 'student',
  };
}

function logSiteActivity(entry: {
  action: ActivityActionType;
  actorEmail: string;
  actorName: string;
  actorDept?: string;
  target?: string;
  detail: string;
  ip?: string;
  deviceLabel?: string;
}) {
  const event: SiteActivityEvent = {
    id: `act-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    action: entry.action,
    actorEmail: String(entry.actorEmail || '').trim().toLowerCase().slice(0, 120),
    actorName: String(entry.actorName || 'User').trim().slice(0, 80),
    actorDept: entry.actorDept ? String(entry.actorDept).slice(0, 24) : undefined,
    target: entry.target ? String(entry.target).trim().slice(0, 120) : undefined,
    detail: String(entry.detail || '').trim().slice(0, 240),
    timestamp: nowStamp(),
    createdAtMs: Date.now(),
    ip: entry.ip ? String(entry.ip).slice(0, 64) : undefined,
    deviceLabel: entry.deviceLabel ? String(entry.deviceLabel).slice(0, 48) : undefined,
  };
  campusState.activityLogs = [event, ...campusState.activityLogs].slice(0, MAX_ACTIVITY_EVENTS);
}

function recordLoginEvent(entry: {
  email: string;
  name: string;
  department: StudentUser['department'];
  event: LoginEvent['event'];
  deviceLabel?: string;
  ip?: string;
  detail?: string;
}) {
  const evt: LoginEvent = {
    id: `evt-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    email: entry.email.trim().toLowerCase(),
    name: entry.name,
    department: entry.department,
    event: entry.event,
    timestamp: nowStamp(),
    deviceLabel: entry.deviceLabel,
    ip: entry.ip,
    detail: entry.detail ? entry.detail.slice(0, 180) : undefined,
  };
  campusState.loginEvents = [evt, ...campusState.loginEvents].slice(0, MAX_ACTIVITY_EVENTS);
}

function formatDueStamp(ms: number): string {
  return new Date(ms).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function checkOverdueHandoversAndRentals(): boolean {
  const now = Date.now();
  let changed = false;

  campusState.transactions = campusState.transactions.map((tx) => {
    let next = tx;

    // Part 5: 48-hour seller non-response reminder (never auto-sell)
    const txCreatedMs = tx.createdAtMs ?? (tx.date ? Date.parse(tx.date) : 0);
    if (
      (tx.type === 'Purchase' || tx.type === 'Rent') &&
      tx.handoverStatus === 'Pending Handover' &&
      txCreatedMs > 0 &&
      now - txCreatedMs >= HANDOVER_48H_MS &&
      !tx.reminder48hSent
    ) {
      changed = true;
      next = { ...next, reminder48hSent: true };
      pushNotification(
        `48h Reminder: Handover for "${tx.resourceName}" with ${tx.buyerName || 'buyer'} is still awaiting your confirmation. Confirm handover or Reject / Cancel to release it.`,
        tx.sellerEmail
      );
      pushNotification(
        `48h Reminder: Seller ${tx.sellerName || tx.counterpartName} has not confirmed handover for "${tx.resourceName}" after 48 hours. Contact them directly via Phone/WhatsApp.`,
        tx.buyerEmail
      );
      for (const mcEmail of MAIN_CREATOR_EMAILS) {
        pushNotification(
          `48h Pending Handover Alert: "${tx.resourceName}" (${tx.buyerName || 'Buyer'} <-> ${tx.sellerName || tx.counterpartName}) has been waiting over 48 hours without seller response.`,
          mcEmail
        );
      }
      logSiteActivity({
        action: 'payment',
        actorEmail: tx.sellerEmail || 'system@psgitech.ac.in',
        actorName: tx.sellerName || tx.counterpartName || 'System',
        target: tx.resourceName,
        detail: `48h unconfirmed handover alert sent to buyer, seller, and Main Creator.`,
      });
    }

    // Part 6: Rental 24h, 2h, and overdue alerts ONLY to that buyer
    if (next.type === 'Rent' && next.handoverStatus === 'Rented' && next.rentalDueAtMs && next.buyerEmail) {
      const remaining = next.rentalDueAtMs - now;
      const dueStr = formatDueStamp(next.rentalDueAtMs);
      if (remaining <= 0 && !next.alertOverdueSent) {
        changed = true;
        next = { ...next, alertOverdueSent: true };
        pushNotification(
          `OVERDUE RENTAL: "${next.resourceName}" was due on ${dueStr}. Please return it to ${next.sellerName || next.counterpartName} immediately!`,
          next.buyerEmail
        );
      } else if (remaining > 0 && remaining <= 2 * 60 * 60 * 1000 && !next.alert2hSent) {
        changed = true;
        next = { ...next, alert2hSent: true };
        pushNotification(
          `Rental Due in < 2 Hours: "${next.resourceName}" must be returned by ${dueStr}.`,
          next.buyerEmail
        );
      } else if (remaining > 2 * 60 * 60 * 1000 && remaining <= 24 * 60 * 60 * 1000 && !next.alert24hSent) {
        changed = true;
        next = { ...next, alert24hSent: true };
        pushNotification(
          `Rental Due Tomorrow (< 24 Hours): "${next.resourceName}" is due on ${dueStr}.`,
          next.buyerEmail
        );
      }
    }

    return next;
  });

  if (changed) {
    persistState();
  }
  return changed;
}

export function pruneExpiredSessions(): boolean {
  const now = Date.now();
  const active: StoredSession[] = [];
  let changed = false;

  const extraRevoked: Array<{ tokenHash: string; expiresAt: number }> = [];

  for (const s of campusState.sessions) {
    if (s.expiresAt > now && now - s.lastActiveAt < SESSION_TTL_MS) {
      active.push(s);
    } else {
      changed = true;
      revokedTokenHashes.add(s.tokenHash);
      extraRevoked.push({ tokenHash: s.tokenHash, expiresAt: now + TOKEN_ENVELOPE_TTL_MS });
      recordLoginEvent({
        email: s.email,
        name: s.name,
        department: s.department,
        event: 'expired',
        deviceLabel: s.deviceLabel,
        ip: s.ip,
      });
      logSiteActivity({
        action: 'session_expired',
        actorEmail: s.email,
        actorName: s.name,
        actorDept: s.department,
        target: s.deviceLabel || 'Session',
        detail: '30-minute idle session expired.',
        ip: s.ip,
        deviceLabel: s.deviceLabel,
      });
    }
  }

  const nextRevoked = [
    ...extraRevoked,
    ...campusState.revokedTokens.filter(
      (r) => r.expiresAt > now && !extraRevoked.some((er) => safeTimingEqualHex(er.tokenHash, r.tokenHash))
    ),
  ].slice(0, 500);
  if (extraRevoked.length > 0 || nextRevoked.length !== campusState.revokedTokens.length) {
    campusState.revokedTokens = nextRevoked;
    changed = true;
  }

  if (changed) {
    campusState.sessions = active;
    persistState();
  }
  return changed;
}

export function getPublicMetrics(viewerUser?: StudentUser | null): PublicMetrics {
  pruneExpiredSessions();
  const now = Date.now();
  const onlineSessions = campusState.sessions.filter(
    (s) => now - (s.lastHeartbeatAt ?? s.lastActiveAt) <= ONLINE_WINDOW_MS
  );
  const onlineByEmail = new Map<
    string,
    { email: string; name: string; department: StudentUser['department']; lastHeartbeatAt: number }
  >();
  for (const s of onlineSessions) {
    const clean = s.email.trim().toLowerCase();
    const hb = s.lastHeartbeatAt ?? s.lastActiveAt;
    const prev = onlineByEmail.get(clean);
    if (!prev || hb > prev.lastHeartbeatAt) {
      onlineByEmail.set(clean, {
        email: clean,
        name: s.name,
        department: s.department,
        lastHeartbeatAt: hb,
      });
    }
  }

  const todayDate = new Date(now).toISOString().slice(0, 10);
  const startOfTodayMs = Date.parse(`${todayDate}T00:00:00.000Z`);
  const signedInTodayEmails = new Set<string>();
  for (const ev of campusState.loginEvents) {
    if ((ev.event === 'login' || ev.event === 'register') && ev.timestamp.startsWith(todayDate)) {
      signedInTodayEmails.add(ev.email.trim().toLowerCase());
    }
  }
  for (const s of campusState.sessions) {
    const activeMs = s.lastHeartbeatAt ?? s.lastActiveAt;
    if (activeMs >= startOfTodayMs) {
      signedInTodayEmails.add(s.email.trim().toLowerCase());
    }
  }

  const showOnlineUsers = Boolean(viewerUser && isMainCreatorEmail(viewerUser.email));
  const onlineUsers = showOnlineUsers
    ? Array.from(onlineByEmail.values()).sort((a, b) => b.lastHeartbeatAt - a.lastHeartbeatAt)
    : undefined;

  return {
    totalRegisteredUsers: campusState.registeredAccounts.length,
    activeLoggedInUsers: onlineByEmail.size,
    onlineNowUsers: onlineByEmail.size,
    signedInTodayUsers: signedInTodayEmails.size,
    totalActiveSessions: campusState.sessions.length,
    totalListings: campusState.resources.length,
    totalOrders: campusState.transactions.length,
    ...(onlineUsers ? { onlineUsers } : {}),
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

export function parseCookies(cookieHeader?: string): Record<string, string> {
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

function extractClientIp(req: Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const realIp = String(req.headers['x-real-ip'] || '').trim();
  const raw = fwd || realIp || req.ip || req.socket?.remoteAddress || 'unknown';
  return raw.replace(/^::ffff:/, '').slice(0, 64);
}

function isHttpsRequest(req: Request): boolean {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const referer = String(req.headers.referer || '').toLowerCase();
  const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  let reqSecure = false;
  try {
    reqSecure = Boolean(req.socket && req.secure);
  } catch {
    reqSecure = false;
  }
  return (
    socketEncrypted ||
    reqSecure ||
    fwdProto.includes('https') ||
    origin.startsWith('https://') ||
    referer.startsWith('https://') ||
    fwdHost.endsWith('.run.app') ||
    fwdHost.endsWith('.vercel.app') ||
    Boolean(process.env.VERCEL) ||
    Boolean(process.env.K_SERVICE && process.env.APP_URL?.startsWith('https://'))
  );
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response) {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0', 'SameSite=Lax'];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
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

export interface AuthedRequest extends Request {
  authUser?: StudentUser;
  authSession?: StoredSession;
  rawBody?: Buffer;
}

export function resolveSessionByToken(
  token: string,
  deviceLabel = 'Web Browser',
  ip?: string
): { user: StudentUser; session: StoredSession; tokenToRefresh?: string } | null {
  if (!token) return null;
  const tokenHash = sha256Hex(token);
  if (
    revokedTokenHashes.has(tokenHash) ||
    campusState.revokedTokens.some((r) => safeTimingEqualHex(r.tokenHash, tokenHash))
  ) {
    return null;
  }

  pruneExpiredSessions();

  const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
  if (sess) {
    const account = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === sess.email.toLowerCase());
    if (account) {
      if (account.banned && !isMainCreatorEmail(account.email)) {
        campusState.sessions = campusState.sessions.filter((s) => s.email.toLowerCase() !== account.email.toLowerCase());
        return null;
      }
      if (ip) sess.ip = ip;
      return { user: toSessionUser(account), session: sess };
    }
  }

  // Cross-instance fallback for active signed v2 tokens (e.g., separate Vercel serverless instances)
  const signed = verifySignedSessionToken(token);
  if (!signed) return null;

  const cleanEmail = signed.email.trim().toLowerCase();
  const account = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === cleanEmail);
  if (!account) {
    // Do not auto-invent passwordless accounts when authoritative KV account store does not have this email
    return null;
  }
  if (account.banned && !isMainCreatorEmail(cleanEmail)) {
    return null;
  }

  const now = Date.now();
  const hydratedSess: StoredSession = {
    sessionId: signed.sid || `sess-${now}`,
    tokenHash,
    userId: account.id,
    email: cleanEmail,
    name: account.name,
    department: account.department,
    role: isMainCreatorEmail(cleanEmail) ? 'admin' : 'student',
    loginAt: nowStamp(),
    lastActiveAt: now,
    lastHeartbeatAt: now,
    expiresAt: now + SESSION_TTL_MS,
    deviceLabel,
    ip,
  };
  campusState.sessions = [hydratedSess, ...campusState.sessions];
  const sessionUser = toSessionUser(account);
  return { user: sessionUser, session: hydratedSess };
}

function resolveAuthSession(req: AuthedRequest): { user: StudentUser; session: StoredSession; tokenToRefresh?: string } | null {
  const token = extractToken(req);
  if (!token) return null;
  return resolveSessionByToken(token, extractDeviceLabel(req), extractClientIp(req));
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

function buildScopedStateForUser(user: StudentUser) {
  const isAdmin = isMainCreatorEmail(user.email);
  const uEmail = user.email.trim().toLowerCase();
  const metrics = getPublicMetrics(user);

  return {
    metrics,
    resources: campusState.resources,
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
    mediationCases: isAdmin
      ? campusState.mediationCases
      : campusState.mediationCases.filter((mc) => isParticipant(mc, user)),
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

function awardGreenPoints(email: string | undefined, pts: number) {
  if (!email || pts <= 0) return;
  const clean = email.trim().toLowerCase();
  campusState.registeredAccounts = campusState.registeredAccounts.map((acc) =>
    acc.email.toLowerCase() === clean ? { ...acc, greenPoints: acc.greenPoints + pts } : acc
  );
}

export function attachApiErrorHandler(app: express.Express) {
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
}

export interface CreateCampusAppOptions {
  onBroadcast?: (topic: string, targetEmails?: string[]) => void;
  attachErrorHandler?: boolean;
}

export function createCampusApp(options: CreateCampusAppOptions = {}) {
  const app = express();
  app.set('trust proxy', true);

  const broadcastUpdate = (topic: string, targetEmails?: string[]) => {
    options.onBroadcast?.(topic, targetEmails);
  };

  // Vercel Serverless Functions may pre-parse req.body into an object before Express runs.
  // Marking _body = true prevents express.json() from hanging on an already-consumed stream.
  app.use((req, _res, next) => {
    if (
      req.body !== undefined &&
      typeof req.body === 'object' &&
      !Buffer.isBuffer(req.body) &&
      (req.readableEnded || !req.readable)
    ) {
      (req as unknown as { _body?: boolean })._body = true;
    }
    next();
  });

  app.use(express.json({ limit: '16mb' }));

  // Sync optional external KV/Redis state across serverless invocations
  const forcedAuthSyncRoutes = new Set([
    '/auth/session',
    '/auth/register',
    '/auth/login',
    '/auth/logout',
    '/auth/request-reset',
    '/auth/reset-password',
    '/auth/update-account',
  ]);
  app.use('/api', async (req, _res, next) => {
    try {
      if (hasRemoteKv()) {
        if (forcedAuthSyncRoutes.has(req.path)) {
          // These routes explicitly await syncCampusStateFromKv(true) directly before reading accounts
          await syncDiagnosticsFromKv();
        } else {
          await Promise.all([syncCampusStateFromKv(false), syncDiagnosticsFromKv()]);
        }
      }
      next();
    } catch (err) {
      next(err);
    }
  });

  const assetRootDir = process.cwd();

  function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !verifyMutationOrigin(req)) {
      return res.status(403).json({ ok: false, error: 'Cross-origin request rejected.' });
    }
    const resolved = resolveAuthSession(req);
    if (!resolved) {
      return res.status(401).json({ ok: false, error: 'Authentication required. Please sign in with @psgitech.ac.in.' });
    }
    const prevActive = resolved.session.lastActiveAt;
    const now = Date.now();
    resolved.session.lastActiveAt = now;
    resolved.session.expiresAt = now + SESSION_TTL_MS;
    if (now - prevActive >= 5000) {
      persistState();
    }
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

  // --- Public Aggregate Metrics & Health Status (No PII) ---
  app.get('/api/health', async (_req, res) => {
    if (hasRemoteKv()) {
      await syncCampusStateFromKv();
    }
    const metrics = getPublicMetrics();
    res.json({
      ok: true,
      storage: hasRemoteKv() ? 'connected' : 'not connected',
      members: metrics.activeLoggedInUsers,
      registered: metrics.totalRegisteredUsers,
      creators: ALL_CREATORS.length,
    });
  });

  app.get('/api/public-metrics', async (_req, res) => {
    if (hasRemoteKv()) {
      await syncCampusStateFromKv();
    }
    res.json({
      ok: true,
      storage: hasRemoteKv() ? 'connected' : 'not connected',
      metrics: getPublicMetrics(),
    });
  });

  // --- Session & Auth Routes ---
  app.get('/api/auth/session', async (req: AuthedRequest, res) => {
    try {
      const kvSynced = hasRemoteKv() ? await syncCampusStateFromKv(true) : true;
      const resolved = resolveAuthSession(req);
      if (!resolved) {
        if (hasRemoteKv() && !kvSynced) {
          return res.status(503).json({
            ok: false,
            error: 'Database temporarily unreachable. Please retry.',
          });
        }
        clearSessionCookie(req, res);
        return res.json({
          ok: true,
          authenticated: false,
          user: null,
          metrics: getPublicMetrics(),
        });
      }
      const now = Date.now();
      resolved.session.lastActiveAt = now;
      resolved.session.lastHeartbeatAt = now;
      resolved.session.expiresAt = now + SESSION_TTL_MS;
      checkOverdueHandoversAndRentals();
      const existingToken = extractToken(req);
      const activeToken =
        resolved.tokenToRefresh ||
        existingToken ||
        issueSignedSessionToken(resolved.user, resolved.session.sessionId, now + TOKEN_ENVELOPE_TTL_MS);
      if (activeToken) {
        resolved.session.tokenHash = sha256Hex(activeToken);
        setSessionCookie(req, res, activeToken);
      }
      await persistStateNow();
      return res.json({
        ok: true,
        authenticated: true,
        user: resolved.user,
        token: activeToken,
        metrics: getPublicMetrics(resolved.user),
        state: buildScopedStateForUser(resolved.user),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to check session.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/heartbeat', requireAuth, (req: AuthedRequest, res) => {
    if (req.authSession) {
      const now = Date.now();
      req.authSession.lastHeartbeatAt = now;
      req.authSession.lastActiveAt = now;
      req.authSession.expiresAt = now + SESSION_TTL_MS;
      checkOverdueHandoversAndRentals();
      persistState();
    }
    res.json({ ok: true, metrics: getPublicMetrics(req.authUser) });
  });

  app.post('/api/auth/register', async (req, res) => {
    try {
      const kvSynced = await syncCampusStateFromKv(true);
      if (hasRemoteKv() && !kvSynced) {
        return res.status(503).json({
          ok: false,
          error: 'Database temporarily unreachable. Please try again in a moment.',
        });
      }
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
          alreadyExists: true,
          error: 'Account already exists. Please sign in.',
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

      const now = Date.now();
      const sessionUser = toSessionUser(newAcc);
      const sessionId = `sess-${now}-${crypto.randomBytes(3).toString('hex')}`;
      const expiresAt = now + SESSION_TTL_MS;
      const rawToken = issueSignedSessionToken(sessionUser, sessionId, now + TOKEN_ENVELOPE_TTL_MS);
      const deviceLabel = extractDeviceLabel(req);
      const ip = extractClientIp(req);
      const sessionRecord: StoredSession = {
        sessionId,
        tokenHash: sha256Hex(rawToken),
        userId: sessionUser.id,
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        role: sessionUser.role,
        loginAt: nowStamp(),
        lastActiveAt: now,
        lastHeartbeatAt: now,
        expiresAt,
        deviceLabel,
        ip,
      };

      campusState.registeredAccounts = [newAcc, ...campusState.registeredAccounts];
      campusState.sessions = [sessionRecord, ...campusState.sessions];
      recordLoginEvent({
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        event: 'register',
        deviceLabel,
        ip,
      });
      logSiteActivity({
        action: 'register',
        actorEmail: cleanEmail,
        actorName: sessionUser.name,
        actorDept: sessionUser.department,
        target: sessionUser.regNo,
        detail: `New PSG iTech account registered (${sessionUser.department} · ${sessionUser.academicYear}).`,
        ip,
        deviceLabel,
      });
      upsertVisitLog(sessionUser);

      const savedOk = await persistStateNow(newAcc);
      await flushRemoteKvWrites();
      if (hasRemoteKv() && !savedOk) {
        campusState.registeredAccounts = campusState.registeredAccounts.filter(
          (acc) => acc.email.toLowerCase() !== cleanEmail
        );
        campusState.sessions = campusState.sessions.filter((s) => s.sessionId !== sessionId);
        return res.status(503).json({
          ok: false,
          error: 'Could not save account permanently to database. Please try again in a moment.',
        });
      }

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

  app.post('/api/auth/login', async (req, res) => {
    try {
      const kvSynced = await syncCampusStateFromKv(true);
      if (hasRemoteKv() && !kvSynced) {
        return res.status(503).json({
          ok: false,
          error: 'Database temporarily unreachable. Please try again in a moment.',
        });
      }
      const email = String(req.body?.email || '');
      const password = String(req.body?.password || '');
      const deviceLabel = extractDeviceLabel(req);
      const ip = extractClientIp(req);

      if (!isPsgCollegeEmail(email)) {
        return res.status(400).json({
          ok: false,
          error: `Access restricted: only ${COLLEGE_INFO.name} (${COLLEGE_INFO.allowedEmailDomain}) emails are permitted.`,
        });
      }

      const cleanEmail = email.trim().toLowerCase();
      const account = campusState.registeredAccounts.find((acc) => acc.email.toLowerCase() === cleanEmail);
      if (!account) {
        recordLoginEvent({
          email: cleanEmail,
          name: cleanEmail.split('@')[0],
          department: 'CSE',
          event: 'failed_login',
          deviceLabel,
          ip,
          detail: 'Failed login: unregistered PSG iTech email',
        });
        logSiteActivity({
          action: 'failed_login',
          actorEmail: cleanEmail,
          actorName: cleanEmail.split('@')[0],
          target: 'Sign In',
          detail: 'Failed sign-in attempt (email not registered).',
          ip,
          deviceLabel,
        });
        await persistStateNow();
        return res.status(401).json({
          ok: false,
          notRegistered: true,
          error: 'No account found with this PSG iTech email. Please click "Set Password / Register" first.',
        });
      }

      if (account.banned && !isMainCreatorEmail(cleanEmail)) {
        recordLoginEvent({
          email: cleanEmail,
          name: account.name,
          department: account.department,
          event: 'failed_login',
          deviceLabel,
          ip,
          detail: 'Blocked login attempt for suspended account',
        });
        logSiteActivity({
          action: 'failed_login',
          actorEmail: cleanEmail,
          actorName: account.name,
          actorDept: account.department,
          target: 'Suspended Account',
          detail: 'Blocked sign-in attempt on suspended account.',
          ip,
          deviceLabel,
        });
        await persistStateNow();
        return res.status(403).json({
          ok: false,
          error: account.banReason
            ? `Your account has been suspended by Main Creator: ${account.banReason}`
            : 'Your account has been suspended by Main Creator.',
        });
      }

      const valid = verifyPassword(password, account.passwordHash);
      if (!valid) {
        recordLoginEvent({
          email: cleanEmail,
          name: account.name,
          department: account.department,
          event: 'failed_login',
          deviceLabel,
          ip,
          detail: 'Failed login: incorrect password',
        });
        logSiteActivity({
          action: 'failed_login',
          actorEmail: cleanEmail,
          actorName: account.name,
          actorDept: account.department,
          target: 'Sign In',
          detail: 'Failed sign-in attempt (incorrect password).',
          ip,
          deviceLabel,
        });
        await persistStateNow();
        return res.status(401).json({
          ok: false,
          error: 'Incorrect password. Please check your password or use "Forgot Password".',
        });
      }

      const now = Date.now();
      const sessionUser = toSessionUser(account);
      const sessionId = `sess-${now}-${crypto.randomBytes(3).toString('hex')}`;
      const expiresAt = now + SESSION_TTL_MS;
      const rawToken = issueSignedSessionToken(sessionUser, sessionId, now + TOKEN_ENVELOPE_TTL_MS);
      const sessionRecord: StoredSession = {
        sessionId,
        tokenHash: sha256Hex(rawToken),
        userId: sessionUser.id,
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        role: sessionUser.role,
        loginAt: nowStamp(),
        lastActiveAt: now,
        lastHeartbeatAt: now,
        expiresAt,
        deviceLabel,
        ip,
      };

      campusState.sessions = [sessionRecord, ...campusState.sessions];
      recordLoginEvent({
        email: cleanEmail,
        name: sessionUser.name,
        department: sessionUser.department,
        event: 'login',
        deviceLabel,
        ip,
      });
      logSiteActivity({
        action: 'login',
        actorEmail: cleanEmail,
        actorName: sessionUser.name,
        actorDept: sessionUser.department,
        target: deviceLabel,
        detail: `Signed in cleanly (${sessionUser.role === 'admin' ? 'Main Creator' : 'Member'}).`,
        ip,
        deviceLabel,
      });
      upsertVisitLog(sessionUser);
      await persistStateNow();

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

  app.post('/api/auth/logout', async (req: AuthedRequest, res) => {
    await syncCampusStateFromKv(true);
    const token = extractToken(req);
    const ip = extractClientIp(req);
    const deviceLabel = extractDeviceLabel(req);
    if (token) {
      const tokenHash = sha256Hex(token);
      revokedTokenHashes.add(tokenHash);
      campusState.revokedTokens = [
        { tokenHash, expiresAt: Date.now() + SESSION_TTL_MS },
        ...campusState.revokedTokens.filter((r) => !safeTimingEqualHex(r.tokenHash, tokenHash)),
      ].slice(0, 500);
      const sess = campusState.sessions.find((s) => safeTimingEqualHex(s.tokenHash, tokenHash));
      campusState.sessions = campusState.sessions.filter((s) => !safeTimingEqualHex(s.tokenHash, tokenHash));
      if (sess) {
        recordLoginEvent({
          email: sess.email,
          name: sess.name,
          department: sess.department,
          event: 'logout',
          deviceLabel: sess.deviceLabel || deviceLabel,
          ip: ip || sess.ip,
        });
        logSiteActivity({
          action: 'logout',
          actorEmail: sess.email,
          actorName: sess.name,
          actorDept: sess.department,
          target: sess.deviceLabel || deviceLabel,
          detail: 'Signed out of RE:SOURCE.',
          ip: ip || sess.ip,
          deviceLabel: sess.deviceLabel || deviceLabel,
        });
      }
      await persistStateNow();
      broadcastUpdate('metrics');
    }
    clearSessionCookie(req, res);
    res.json({ ok: true, metrics: getPublicMetrics() });
  });

  app.post('/api/auth/request-reset', async (req, res) => {
    try {
      const kvSynced = await syncCampusStateFromKv(true);
      if (hasRemoteKv() && !kvSynced) {
        return res.status(503).json({
          ok: false,
          error: 'Database temporarily unreachable. Please try again in a moment.',
        });
      }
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
        return res.status(400).json({
          ok: false,
          notRegistered: true,
          error: 'No registered account found for this PSG iTech email. Create an account first.',
        });
      }
      const code = String(crypto.randomInt(100000, 1000000));
      campusState.passwordResets[cleanEmail] = {
        codeHash: sha256Hex(code),
        expiresAt: Date.now() + 10 * 60 * 1000,
        attempts: 0,
        requestedAt: nowStamp(),
        adminCode: code,
      };
      logSiteActivity({
        action: 'admin_action',
        actorEmail: cleanEmail,
        actorName: cleanEmail.split('@')[0],
        target: 'Password Reset',
        detail: 'Requested 6-digit password reset verification code.',
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      await persistStateNow();
      await flushRemoteKvWrites();
      console.info(`[RE:SOURCE Auth] Password reset requested for ${cleanEmail} (6-digit code logged for Main Creator verification).`);
      return res.json({
        ok: true,
        message: `Reset request submitted. Contact Main Creator ${MAIN_CREATOR.name} (${MAIN_CREATOR.email}) for your 6-digit verification code.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to issue reset code.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/reset-password', async (req, res) => {
    try {
      const kvSynced = await syncCampusStateFromKv(true);
      if (hasRemoteKv() && !kvSynced) {
        return res.status(503).json({
          ok: false,
          error: 'Database temporarily unreachable. Please try again in a moment.',
        });
      }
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
        await persistStateNow();
        return res.status(400).json({ ok: false, error: 'Verification code expired or not requested. Request a new code.' });
      }
      if (resetRec.attempts >= 5) {
        return res.status(429).json({ ok: false, error: 'Too many invalid code attempts. Request a new code.' });
      }

      if (!safeTimingEqualHex(resetRec.codeHash, sha256Hex(code))) {
        resetRec.attempts += 1;
        await persistStateNow();
        return res.status(400).json({ ok: false, error: 'Invalid 6-digit verification code.' });
      }

      const idx = campusState.registeredAccounts.findIndex((acc) => acc.email.toLowerCase() === cleanEmail);
      if (idx < 0) {
        return res.status(404).json({ ok: false, error: 'Account not found.' });
      }

      const prevAcc = campusState.registeredAccounts[idx];
      const updatedAcc: RegisteredAccount = {
        ...prevAcc,
        passwordHash: hashPassword(newPassword),
      };
      campusState.registeredAccounts[idx] = updatedAcc;
      delete campusState.passwordResets[cleanEmail];
      campusState.sessions = campusState.sessions.filter((s) => s.email.toLowerCase() !== cleanEmail);
      logSiteActivity({
        action: 'admin_action',
        actorEmail: cleanEmail,
        actorName: updatedAcc.name,
        actorDept: updatedAcc.department,
        target: 'Password Reset',
        detail: 'Password updated via Main Creator verification code.',
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      const savedOk = await persistStateNow(updatedAcc);
      await flushRemoteKvWrites();
      if (hasRemoteKv() && !savedOk) {
        campusState.registeredAccounts[idx] = prevAcc;
        return res.status(503).json({
          ok: false,
          error: 'Could not save updated password to database. Please try again in a moment.',
        });
      }
      broadcastUpdate('metrics');
      return res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reset password.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/auth/update-account', requireAuth, async (req: AuthedRequest, res) => {
    await syncCampusStateFromKv(true);
    const actor = req.authUser!;
    const targetEmail = String(req.body?.targetEmail || '').trim().toLowerCase();
    const updates = (req.body?.updates || {}) as Partial<RegisteredAccount>;

    if (!targetEmail) {
      return res.status(400).json({ ok: false, error: 'Missing target email.' });
    }

    const actorIsMain = isMainCreatorEmail(actor.email);
    const isSelf = actor.email.toLowerCase() === targetEmail;
    if (!actorIsMain && !isSelf) {
      return res.status(403).json({ ok: false, error: 'Forbidden: Main Creator admin privileges required.' });
    }

    if (updates.password && updates.password.trim().length > 0 && updates.password.trim().length < 6) {
      return res.status(400).json({ ok: false, error: 'Password must be at least 6 characters long.' });
    }

    let updatedAcc: RegisteredAccount | undefined;
    campusState.registeredAccounts = campusState.registeredAccounts.map((acc) => {
      if (acc.email.toLowerCase() !== targetEmail) return acc;
      updatedAcc = {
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
        ...(actorIsMain && updates.banned !== undefined && !isMainCreatorEmail(acc.email)
          ? { banned: Boolean(updates.banned), banReason: updates.banReason }
          : {}),
        ...(updates.password && updates.password.trim().length >= 6
          ? { passwordHash: hashPassword(updates.password.trim()) }
          : {}),
      };
      return updatedAcc;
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

    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: targetEmail,
      detail: isSelf ? 'Updated own account profile.' : `Main Creator modified account details for ${targetEmail}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    const savedOk = await persistStateNow(updatedAcc);
    await flushRemoteKvWrites();
    if (hasRemoteKv() && updates.password && !savedOk) {
      return res.status(503).json({
        ok: false,
        error: 'Could not save updated password to database. Please try again in a moment.',
      });
    }
    broadcastUpdate('account');
    return res.json({
      ok: true,
      updatedUser: isSelf && updatedAcc ? toSessionUser(updatedAcc) : undefined,
      state: buildScopedStateForUser(actor),
    });
  });

  // --- Authenticated Scoped State ---
  app.get('/api/campus-state', requireAuth, async (req: AuthedRequest, res) => {
    if (hasRemoteKv()) {
      await syncCampusStateFromKv();
    }
    checkOverdueHandoversAndRentals();
    return res.json({ ok: true, state: buildScopedStateForUser(req.authUser!) });
  });

  // --- Main Creator Only: Live Activity Monitor (5000 latest events, HTTP polling) ---
  app.get('/api/admin/activity-monitor', requireAdmin, async (req: AuthedRequest, res) => {
    try {
      if (hasRemoteKv()) {
        await syncCampusStateFromKv(true);
      }
      pruneExpiredSessions();

      const filterUser = String(req.query?.user || '').trim().toLowerCase();
      const filterAction = String(req.query?.action || '').trim().toLowerCase();
      const filterDate = String(req.query?.date || '').trim();
      const filterQ = String(req.query?.q || '').trim().toLowerCase();

      const matchesFilters = (item: {
        actorEmail?: string;
        actorName?: string;
        email?: string;
        name?: string;
        action?: string;
        event?: string;
        timestamp?: string;
        target?: string;
        detail?: string;
        ip?: string;
        deviceLabel?: string;
      }) => {
        const emailVal = (item.actorEmail || item.email || '').toLowerCase();
        const nameVal = (item.actorName || item.name || '').toLowerCase();
        const actionVal = (item.action || item.event || '').toLowerCase();
        const tsVal = item.timestamp || '';
        if (filterUser && !emailVal.includes(filterUser) && !nameVal.includes(filterUser)) return false;
        if (filterAction && filterAction !== 'all' && actionVal !== filterAction) return false;
        if (filterDate && !tsVal.startsWith(filterDate)) return false;
        if (filterQ) {
          const hay = [
            emailVal,
            nameVal,
            actionVal,
            item.target || '',
            item.detail || '',
            item.ip || '',
            item.deviceLabel || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(filterQ)) return false;
        }
        return true;
      };

      const activeSessions = campusState.sessions.map(({ tokenHash: _th, ...rest }) => rest);
      const loginEvents = campusState.loginEvents.filter(matchesFilters);
      const activityLogs = campusState.activityLogs.filter(matchesFilters);

      return res.json({
        ok: true,
        metrics: getPublicMetrics(),
        activeSessions,
        loginEvents,
        activityLogs,
        totalLoginEvents: campusState.loginEvents.length,
        totalActivityEvents: campusState.activityLogs.length,
        registeredUsers: campusState.registeredAccounts.map((a) => ({
          email: a.email,
          name: a.name,
          department: a.department,
        })),
        lastSyncedAt: new Date().toISOString(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load activity monitor.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // --- Admin-Only Live Login Analytics & Controls ---
  app.get('/api/admin/analytics', requireAdmin, (_req: AuthedRequest, res) => {
    const metrics = getPublicMetrics();
    const now = Date.now();
    const pendingResets = Object.entries(campusState.passwordResets)
      .filter(([, rec]) => rec && rec.expiresAt > now)
      .map(([email, rec]) => ({
        email,
        code: rec.adminCode || '******',
        requestedAt: rec.requestedAt || '',
      }));
    return res.json({
      ok: true,
      metrics,
      registeredAccounts: campusState.registeredAccounts.map(sanitizeAccount),
      activeSessions: campusState.sessions.map(({ tokenHash: _th, ...rest }) => rest),
      visitLogs: campusState.visitLogs,
      loginEvents: campusState.loginEvents.slice(0, 500),
      searchLogs: campusState.searchLogs,
      transactions: campusState.transactions,
      reports: campusState.reports,
      mediationCases: campusState.mediationCases,
      posts: campusState.posts,
      pendingResets,
    });
  });

  app.post('/api/admin/users/:email/ban', requireAdmin, async (req: AuthedRequest, res) => {
    await syncCampusStateFromKv(true);
    const actor = req.authUser!;
    const targetEmail = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
    if (!targetEmail) return res.status(400).json({ ok: false, error: 'Missing target email.' });
    if (isMainCreatorEmail(targetEmail)) {
      return res.status(400).json({ ok: false, error: 'Cannot ban the Main Creator account.' });
    }
    const target = campusState.registeredAccounts.find((a) => a.email.toLowerCase() === targetEmail);
    if (!target) {
      return res.status(404).json({ ok: false, error: 'User account not found.' });
    }
    const nextBanned = req.body?.banned !== undefined ? Boolean(req.body.banned) : !Boolean(target.banned);
    const banReason = String(req.body?.banReason || '').trim() || undefined;

    let updatedTarget: RegisteredAccount | undefined;
    campusState.registeredAccounts = campusState.registeredAccounts.map((a) => {
      if (a.email.toLowerCase() !== targetEmail) return a;
      updatedTarget = {
        ...a,
        banned: nextBanned,
        banReason: nextBanned ? banReason || 'Suspended by Main Creator.' : undefined,
      };
      return updatedTarget;
    });
    if (nextBanned) {
      campusState.sessions = campusState.sessions.filter((s) => s.email.toLowerCase() !== targetEmail);
    }

    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: targetEmail,
      detail: nextBanned ? `Suspended user account (${banReason || 'policy violation'}).` : 'Unbanned user account.',
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    await persistStateNow(updatedTarget);
    broadcastUpdate('account');
    return res.json({
      ok: true,
      registeredAccounts: campusState.registeredAccounts.map(sanitizeAccount),
      state: buildScopedStateForUser(actor),
    });
  });

  app.delete('/api/admin/users/:email', requireAdmin, async (req: AuthedRequest, res) => {
    await syncCampusStateFromKv(true);
    const actor = req.authUser!;
    const targetEmail = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
    if (!targetEmail) return res.status(400).json({ ok: false, error: 'Missing target email.' });
    if (isMainCreatorEmail(targetEmail)) {
      return res.status(400).json({ ok: false, error: 'Cannot delete the Main Creator account.' });
    }
    const existed = campusState.registeredAccounts.some((a) => a.email.toLowerCase() === targetEmail);
    if (!existed) {
      return res.status(404).json({ ok: false, error: 'User account not found.' });
    }

    campusState.registeredAccounts = campusState.registeredAccounts.filter(
      (a) => a.email.toLowerCase() !== targetEmail
    );
    campusState.sessions = campusState.sessions.filter((s) => s.email.toLowerCase() !== targetEmail);
    delete campusState.passwordResets[targetEmail];

    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: targetEmail,
      detail: `Main Creator deleted user account ${targetEmail}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    await Promise.all([hdelRemoteField(ACCOUNTS_HASH_KEY, targetEmail), persistStateNow()]);
    broadcastUpdate('account');
    return res.json({
      ok: true,
      registeredAccounts: campusState.registeredAccounts.map(sanitizeAccount),
      state: buildScopedStateForUser(actor),
    });
  });

  app.patch('/api/admin/transactions/:id', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const txId = req.params.id;
    const existing = campusState.transactions.find((t) => t.id === txId);
    if (!existing) return res.status(404).json({ ok: false, error: 'Transaction not found.' });

    const body = req.body || {};
    campusState.transactions = campusState.transactions.map((t) =>
      t.id === txId
        ? {
            ...t,
            ...(body.status !== undefined ? { status: String(body.status) } : {}),
            ...(body.borrowStatus !== undefined ? { borrowStatus: body.borrowStatus } : {}),
            ...(body.damageFineStatus !== undefined ? { damageFineStatus: body.damageFineStatus } : {}),
            ...(body.note !== undefined ? { note: String(body.note) } : {}),
          }
        : t
    );

    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: existing.resourceName,
      detail: `Main Creator updated transaction ${txId} (${String(body.status || existing.status)}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    persistState();
    broadcastUpdate('orders');
    return res.json({ ok: true, transactions: campusState.transactions, state: buildScopedStateForUser(actor) });
  });

  app.patch('/api/admin/mediations/:id', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const caseId = req.params.id;
    const existing = campusState.mediationCases.find((m) => m.id === caseId);
    if (!existing) return res.status(404).json({ ok: false, error: 'Mediation case not found.' });

    const body = req.body || {};
    const nextStatus = body.status as MediationCase['status'] | undefined;
    const nextAgreed =
      body.agreedFineAmount !== undefined ? Math.max(0, Math.round(Number(body.agreedFineAmount) || 0)) : existing.agreedFineAmount;
    const adminNote = String(body.note || '').trim();

    const updated: MediationCase = {
      ...existing,
      ...(nextStatus && ['Open', 'Proposed', 'Agreed', 'Paid'].includes(nextStatus) ? { status: nextStatus } : {}),
      ...(nextAgreed !== undefined ? { agreedFineAmount: nextAgreed } : {}),
      ...(adminNote
        ? {
            messages: [
              ...existing.messages,
              {
                id: `mm-${Date.now()}`,
                senderEmail: actor.email,
                senderName: `${actor.name} (Main Creator)`,
                senderRole: 'system' as const,
                text: adminNote,
                suggestedFineAmount: nextAgreed,
                timestamp: nowStamp(),
              },
            ],
          }
        : {}),
      updatedAt: nowStamp(),
    };

    campusState.mediationCases = campusState.mediationCases.map((m) => (m.id === caseId ? updated : m));

    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: existing.resourceName,
      detail: `Main Creator updated mediation case ${caseId} -> ${updated.status}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    persistState();
    broadcastUpdate('mediation');
    return res.json({ ok: true, mediationCases: campusState.mediationCases, state: buildScopedStateForUser(actor) });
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
    logSiteActivity({
      action: 'resource_added',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: newItem.name,
      detail: `Added ${newItem.action} listing "${newItem.name}" (${newItem.category}${newItem.price > 0 ? ` · ₹${newItem.price}` : ' · Free'}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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

    if (
      updates.status !== undefined &&
      updates.status !== existing.status &&
      !isAdmin &&
      (existing.status === 'Reserved' || existing.status === 'Rented')
    ) {
      return res.status(409).json({
        ok: false,
        error:
          existing.status === 'Reserved'
            ? 'This item is currently Reserved / Pending handover. Use Confirm Handover or Reject / Cancel in your Dashboard.'
            : 'This item is currently Rented. Use Confirm return in your Dashboard when returned.',
      });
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
    logSiteActivity({
      action: !isOwner && isAdmin ? 'admin_action' : 'resource_edited',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: updatedItem.name,
      detail:
        !isOwner && isAdmin
          ? `Main Creator edited listing "${updatedItem.name}" (Status: ${updatedItem.status}).`
          : `Edited listing "${updatedItem.name}" (Status: ${updatedItem.status}${updatedItem.price > 0 ? ` · ₹${updatedItem.price}` : ''}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    const isAdmin = isMainCreatorEmail(user.email);
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ ok: false, error: 'Only the seller or Main Creator can delete this listing.' });
    }
    campusState.resources = campusState.resources.filter((r) => r.id !== targetId);
    logSiteActivity({
      action: !isOwner && isAdmin ? 'admin_action' : 'resource_deleted',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: existing.name,
      detail:
        !isOwner && isAdmin
          ? `Main Creator deleted listing "${existing.name}" (owned by ${existing.sellerName}).`
          : `Deleted listing "${existing.name}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    if (
      resource.status === 'Sold' ||
      resource.status === 'Reserved' ||
      resource.status === 'Rented' ||
      resource.status === 'Paused' ||
      resource.quantity <= 0
    ) {
      return res.status(400).json({ ok: false, error: `This resource is currently ${resource.status}.` });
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
    logSiteActivity({
      action: 'negotiation',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: resource.name,
      detail: `Submitted price offer of ₹${neg.offeredPrice} to ${resource.sellerName}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    const historyAction: NegotiationHistoryEntry['action'] =
      action === 'Accepted' ? 'Accepted' : action === 'Declined' ? 'Declined' : 'Counter';
    let entryPrice: number | undefined;

    if (action === 'Accepted') {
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

    logSiteActivity({
      action: 'negotiation',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: neg.resourceName,
      detail: `Negotiation response: ${nextStatus}${entryPrice ? ` (₹${entryPrice})` : ''}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('negotiations', [neg.buyerEmail || '', neg.sellerEmail || '']);

    return res.json({ ok: true, negotiation: updated, state: buildScopedStateForUser(user) });
  });

  // --- Campus Handover & Mutual Deal Orders (Online Payments Removed / Coming Soon) ---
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
      const rawDays = Number(body.rentalDays);
      const rawWeeks = Number(body.rentWeeks);
      const rentalDays = Math.max(
        1,
        Math.min(
          365,
          Math.floor(
            Number.isFinite(rawDays) && rawDays >= 1
              ? rawDays
              : Number.isFinite(rawWeeks) && rawWeeks >= 1
              ? rawWeeks * 7
              : 7
          )
        )
      );
      const rentWeeks = Math.max(1, Math.round((rentalDays / 7) * 10) / 10);
      const rentReturnDate = body.rentReturnDate ? String(body.rentReturnDate) : undefined;
      const rentMutualNote = body.rentMutualNote ? String(body.rentMutualNote) : undefined;

      const calcRentalTotal = (unitPrice: number, unit: 'week' | 'month' | undefined, days: number) => {
        const perDay = unit === 'month' ? unitPrice / 30 : unitPrice / 7;
        return Math.max(1, Math.round(perDay * days));
      };

      if (!['Purchase', 'Rent', 'Fine'].includes(actionType)) {
        return res.status(400).json({ ok: false, error: 'Invalid order type.' });
      }

      const isCampusOffline =
        paymentMethod === 'Cash on Campus Handover' || paymentMethod === 'Mutual Deal (Settle with Owner)';
      if (!isCampusOffline) {
        return res.status(400).json({
          ok: false,
          error: 'Online payment is coming soon! Please select Cash on Campus Handover or Mutual Deal (Settle with Owner).',
        });
      }

      if (actionType !== 'Fine' && (!buyerPhone || !buyerWhatsapp)) {
        return res.status(400).json({ ok: false, error: 'Phone and WhatsApp numbers are required for campus handover.' });
      }

      if (buyerPhone && buyerWhatsapp && (buyerPhone !== buyer.phone || buyerWhatsapp !== buyer.whatsapp)) {
        campusState.registeredAccounts = campusState.registeredAccounts.map((a) =>
          a.email.toLowerCase() === buyer.email.toLowerCase()
            ? { ...a, phone: buyerPhone, whatsapp: buyerWhatsapp }
            : a
        );
      }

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
          return res.status(403).json({ ok: false, error: 'Only the borrower/buyer can settle this damage fine.' });
        }
        if (fineTx.damageFineStatus === 'Paid by Buyer') {
          return res.status(409).json({ ok: false, error: 'This damage fine has already been settled.' });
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
        if (
          resource.status === 'Sold' ||
          resource.status === 'Paused' ||
          resource.status === 'Reserved' ||
          resource.status === 'Rented' ||
          resource.quantity <= 0
        ) {
          return res.status(409).json({
            ok: false,
            error:
              resource.status === 'Paused'
                ? 'This listing is currently paused by the seller.'
                : resource.status === 'Reserved'
                ? 'This listing is Reserved / Pending handover with another buyer.'
                : resource.status === 'Rented'
                ? 'This listing is currently Rented out.'
                : 'This resource is already Sold Out.',
          });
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
          actionType === 'Rent'
            ? calcRentalTotal(resource.price, resource.rentPeriodUnit, rentalDays)
            : Math.round(resource.price);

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
            actionType === 'Rent'
              ? calcRentalTotal(neg.agreedPrice, resource.rentPeriodUnit, rentalDays)
              : Math.round(neg.agreedPrice);
        } else {
          amountInr = listedPriceInr;
        }
      }

      if (!Number.isFinite(amountInr) || amountInr <= 0) {
        return res.status(400).json({ ok: false, error: 'Invalid payable amount.' });
      }

      const now = Date.now();
      const orderId = `ord-${now}-${crypto.randomBytes(2).toString('hex')}`;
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
        rentDuration: actionType === 'Rent' ? `${rentalDays} Day(s)` : undefined,
        rentalDays: actionType === 'Rent' ? rentalDays : undefined,
        rentReturnDate,
        rentMutualNote,
        buyerPhone,
        buyerWhatsapp,
        createdAt: nowStamp(),
        expiresAt: now + 48 * 60 * 60 * 1000,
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
        const estimatedDueMs = actionType === 'Rent' ? now + rentalDays * 86_400_000 : undefined;
        const estimatedReturnDate =
          rentReturnDate || (estimatedDueMs ? new Date(estimatedDueMs).toISOString().slice(0, 10) : undefined);

        const tx: CampusTransaction = {
          id: `tx-${now}-${crypto.randomBytes(2).toString('hex')}`,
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
              ? `Reserved / Pending handover (${rentalDays}d) · ${paymentMethod}`
              : `Reserved / Pending handover · ${paymentMethod}`,
          handoverStatus: 'Pending Handover',
          borrowStatus: actionType === 'Rent' ? 'Requested' : undefined,
          rentDuration: actionType === 'Rent' ? `${rentalDays} Day(s)` : undefined,
          rentalDays: actionType === 'Rent' ? rentalDays : undefined,
          returnDate: actionType === 'Rent' ? estimatedReturnDate : undefined,
          handoverPhoto: resObj?.images?.[0],
          note: rentMutualNote,
          date: new Date(now).toISOString().slice(0, 10),
          createdAtMs: now,
          amount: amountInr,
        };
        handoverOrder.transactionId = tx.id;
        campusState.transactions = [tx, ...campusState.transactions];

        // Part 5 & 6: Mark item as Reserved (NOT Sold/Rented) until seller confirms in-person handover
        if (resObj) {
          campusState.resources = campusState.resources.map((r) =>
            r.id === resObj.id
              ? {
                  ...r,
                  status: 'Reserved',
                  reservedByEmail: buyer.email,
                  reservedByName: buyer.name,
                  reservedAtMs: now,
                  reservedTxId: tx.id,
                  reservedOrderId: orderId,
                }
              : r
          );
        }
        if (negotiationId) {
          campusState.negotiations = campusState.negotiations.map((n) =>
            n.id === negotiationId ? { ...n, purchasedTxId: tx.id } : n
          );
        }
      }

      if (actionType === 'Fine') {
        pushNotification(
          `${buyer.name} settled the damage fine for "${resourceName}" (₹${amountInr} · ${paymentMethod}).`,
          sellerEmail
        );
      } else {
        pushNotification(
          `${buyer.name} reserved "${resourceName}" (${actionType === 'Rent' ? `${rentalDays} day(s) rental` : 'Purchase'} · ₹${amountInr} via ${paymentMethod}). Meet on campus and press Confirm Handover or Reject / Cancel in your Dashboard.`,
          sellerEmail
        );
        pushNotification(
          `Reserved "${resourceName}" (${actionType === 'Rent' ? `${rentalDays} day(s)` : 'Purchase'}). Contact ${sellerName} via Phone/WhatsApp — seller will confirm handover in person.`,
          buyer.email
        );
      }

      logSiteActivity({
        action: 'payment',
        actorEmail: buyer.email,
        actorName: buyer.name,
        actorDept: buyer.department,
        target: resourceName,
        detail:
          actionType === 'Fine'
            ? `Settled damage fine (${paymentMethod}) · ₹${amountInr}.`
            : `Reserved "${resourceName}" for ${actionType}${actionType === 'Rent' ? ` (${rentalDays}d, ~${rentWeeks}w)` : ''} (${paymentMethod}) · ₹${amountInr} [Pending Seller Handover].`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      broadcastUpdate('orders', [buyer.email, sellerEmail || '']);
      broadcastUpdate('resources');
      return res.json({ ok: true, order: handoverOrder, state: buildScopedStateForUser(buyer) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to confirm campus handover order.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/payments/orders/:orderId/cancel', requireAuth, (req: AuthedRequest, res) => {
    const buyer = req.authUser!;
    const order = campusState.paymentOrders.find((o) => o.id === req.params.orderId);
    if (!order) return res.status(404).json({ ok: false, error: 'Order not found.' });
    if (order.buyerEmail.toLowerCase() !== buyer.email.toLowerCase() && !isMainCreatorEmail(buyer.email)) {
      return res.status(403).json({ ok: false, error: 'Forbidden.' });
    }
    if (order.status !== 'Cancelled') {
      const linkedTx = order.transactionId
        ? campusState.transactions.find((t) => t.id === order.transactionId)
        : undefined;
      if (linkedTx && (linkedTx.handoverStatus === 'Completed' || linkedTx.handoverStatus === 'Rented')) {
        return res.status(409).json({
          ok: false,
          error: 'Handover already confirmed by seller. Contact seller directly.',
        });
      }

      order.status = 'Cancelled';
      order.settlementStatus = 'Cancelled';
      order.failureReason = 'Cancelled by buyer.';
      if (order.transactionId) {
        campusState.transactions = campusState.transactions.map((t) =>
          t.id === order.transactionId
            ? {
                ...t,
                paymentStatus: 'Cancelled',
                settlementStatus: 'Cancelled',
                handoverStatus: 'Cancelled',
                status: 'Cancelled by Buyer',
              }
            : t
        );
      }
      if (order.negotiationId) {
        campusState.negotiations = campusState.negotiations.map((n) =>
          n.id === order.negotiationId ? { ...n, purchasedTxId: undefined } : n
        );
      }
      if (order.actionType === 'Purchase' || order.actionType === 'Rent') {
        campusState.resources = campusState.resources.map((r) =>
          r.id === order.resourceId
            ? {
                ...r,
                quantity: Math.max(1, r.quantity),
                status: r.status === 'Reserved' ? 'Available' : r.status,
                reservedByEmail: undefined,
                reservedByName: undefined,
                reservedAtMs: undefined,
                reservedTxId: undefined,
                reservedOrderId: undefined,
              }
            : r
        );
      }
      logSiteActivity({
        action: 'payment',
        actorEmail: buyer.email,
        actorName: buyer.name,
        actorDept: buyer.department,
        target: order.resourceName,
        detail: `Cancelled reservation order (${order.actionType} · ₹${order.amountInr}).`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      broadcastUpdate('orders', [order.buyerEmail, order.sellerEmail || '']);
      broadcastUpdate('resources');
    }
    return res.json({ ok: true, order, state: buildScopedStateForUser(buyer) });
  });

  // --- Seller-Only Handover Confirmation, Rejection, & Rental Return (Strictly 403 for non-seller) ---
  app.post('/api/transactions/:id/confirm-handover', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });

    const isSeller =
      tx.sellerId === user.id ||
      (Boolean(tx.sellerEmail) && tx.sellerEmail!.toLowerCase() === user.email.toLowerCase());
    if (!isSeller) {
      return res.status(403).json({
        ok: false,
        error: 'Forbidden: Only this listing seller can confirm physical handover.',
      });
    }
    if (tx.handoverStatus === 'Completed' || tx.handoverStatus === 'Rented') {
      return res.status(409).json({ ok: false, error: 'Handover has already been confirmed.' });
    }
    if (tx.handoverStatus === 'Cancelled' || tx.handoverStatus === 'Returned') {
      return res.status(409).json({ ok: false, error: 'This transaction is already closed or cancelled.' });
    }

    const now = Date.now();
    if (tx.type === 'Purchase') {
      campusState.transactions = campusState.transactions.map((t) =>
        t.id === tx.id
          ? {
              ...t,
              handoverStatus: 'Completed',
              status: 'Sold & Handed Over',
            }
          : t
      );
      campusState.resources = campusState.resources.map((r) =>
        r.id === tx.resourceId
          ? {
              ...r,
              status: 'Sold',
              quantity: 0,
              reservedByEmail: undefined,
              reservedByName: undefined,
              reservedAtMs: undefined,
              reservedTxId: undefined,
              reservedOrderId: undefined,
            }
          : r
      );
      awardGreenPoints(tx.buyerEmail, 25);
      awardGreenPoints(tx.sellerEmail, 25);
      pushNotification(
        `${user.name} confirmed physical handover for "${tx.resourceName}". Purchase marked as Sold!`,
        tx.buyerEmail
      );
      logSiteActivity({
        action: 'payment',
        actorEmail: user.email,
        actorName: user.name,
        actorDept: user.department,
        target: tx.resourceName,
        detail: `Seller confirmed purchase handover & marked "${tx.resourceName}" as Sold.`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
    } else if (tx.type === 'Rent') {
      const rentalDays = Math.max(1, Number(tx.rentalDays) || 7);
      const dueAtMs = now + rentalDays * 86_400_000;
      const dueDateIso = new Date(dueAtMs).toISOString().slice(0, 10);
      const dueDisplay = formatDueStamp(dueAtMs);

      campusState.transactions = campusState.transactions.map((t) =>
        t.id === tx.id
          ? {
              ...t,
              handoverStatus: 'Rented',
              borrowStatus: 'Borrowed',
              rentalDays,
              rentDuration: `${rentalDays} Day(s)`,
              rentalStartMs: now,
              rentalDueAtMs: dueAtMs,
              returnDate: dueDateIso,
              status: `Rented · Due ${dueDisplay}`,
            }
          : t
      );
      campusState.resources = campusState.resources.map((r) =>
        r.id === tx.resourceId
          ? {
              ...r,
              status: 'Rented',
              rentedDueAtMs: dueAtMs,
              reservedByEmail: undefined,
              reservedByName: undefined,
              reservedAtMs: undefined,
              reservedTxId: undefined,
              reservedOrderId: undefined,
            }
          : r
      );
      awardGreenPoints(tx.buyerEmail, 25);
      awardGreenPoints(tx.sellerEmail, 25);
      pushNotification(
        `${user.name} confirmed rental handover for "${tx.resourceName}" (${rentalDays} day(s)). Due back by ${dueDisplay}.`,
        tx.buyerEmail
      );
      logSiteActivity({
        action: 'payment',
        actorEmail: user.email,
        actorName: user.name,
        actorDept: user.department,
        target: tx.resourceName,
        detail: `Seller confirmed rental handover (${rentalDays} day(s), due ${dueDisplay}).`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
    } else {
      return res.status(400).json({ ok: false, error: 'Unsupported handover type.' });
    }

    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    broadcastUpdate('resources');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/transactions/:id/reject-handover', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });

    const isSeller =
      tx.sellerId === user.id ||
      (Boolean(tx.sellerEmail) && tx.sellerEmail!.toLowerCase() === user.email.toLowerCase());
    if (!isSeller) {
      return res.status(403).json({
        ok: false,
        error: 'Forbidden: Only this listing seller can reject or cancel this reservation.',
      });
    }
    if (tx.handoverStatus === 'Completed' || tx.handoverStatus === 'Rented' || tx.handoverStatus === 'Returned') {
      return res.status(409).json({
        ok: false,
        error: 'Cannot reject after handover is already completed.',
      });
    }
    if (tx.handoverStatus === 'Cancelled') {
      return res.status(409).json({ ok: false, error: 'Reservation is already cancelled.' });
    }

    campusState.transactions = campusState.transactions.map((t) =>
      t.id === tx.id
        ? {
            ...t,
            handoverStatus: 'Cancelled',
            paymentStatus: 'Cancelled',
            settlementStatus: 'Cancelled',
            status: 'Rejected / Cancelled by Seller',
            borrowStatus: t.type === 'Rent' ? 'Returned' : t.borrowStatus,
          }
        : t
    );

    if (tx.paymentOrderId) {
      campusState.paymentOrders = campusState.paymentOrders.map((o) =>
        o.id === tx.paymentOrderId
          ? {
              ...o,
              status: 'Cancelled',
              settlementStatus: 'Cancelled',
              failureReason: 'Rejected / cancelled by seller.',
            }
          : o
      );
    }

    if (tx.negotiationId) {
      campusState.negotiations = campusState.negotiations.map((n) =>
        n.id === tx.negotiationId ? { ...n, purchasedTxId: undefined } : n
      );
    }

    campusState.resources = campusState.resources.map((r) =>
      r.id === tx.resourceId
        ? {
            ...r,
            status: 'Available',
            quantity: Math.max(1, r.quantity),
            reservedByEmail: undefined,
            reservedByName: undefined,
            reservedAtMs: undefined,
            reservedTxId: undefined,
            reservedOrderId: undefined,
            rentedDueAtMs: undefined,
          }
        : r
    );

    pushNotification(
      `${user.name} cancelled / rejected the reservation for "${tx.resourceName}". The item is Available again.`,
      tx.buyerEmail
    );
    logSiteActivity({
      action: 'payment',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Seller rejected / cancelled pending handover for "${tx.resourceName}" — restored to Available.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    broadcastUpdate('resources');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/transactions/:id/confirm-return', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });

    const isSeller =
      tx.sellerId === user.id ||
      (Boolean(tx.sellerEmail) && tx.sellerEmail!.toLowerCase() === user.email.toLowerCase());
    if (!isSeller) {
      return res.status(403).json({
        ok: false,
        error: 'Forbidden: Only this listing seller can confirm return.',
      });
    }
    if (tx.type !== 'Rent' && tx.type !== 'Borrow') {
      return res.status(400).json({ ok: false, error: 'Return confirmation only applies to rented or borrowed items.' });
    }
    if (tx.handoverStatus === 'Returned') {
      return res.status(409).json({ ok: false, error: 'Return has already been confirmed.' });
    }

    campusState.transactions = campusState.transactions.map((t) =>
      t.id === tx.id
        ? {
            ...t,
            handoverStatus: 'Returned',
            borrowStatus: 'Returned',
            status:
              t.damageFineStatus === 'Fine Charged'
                ? t.status
                : 'Returned Clean to Owner',
          }
        : t
    );

    campusState.resources = campusState.resources.map((r) =>
      r.id === tx.resourceId
        ? {
            ...r,
            status: 'Available',
            quantity: Math.max(1, r.quantity),
            rentedDueAtMs: undefined,
            reservedByEmail: undefined,
            reservedByName: undefined,
            reservedAtMs: undefined,
            reservedTxId: undefined,
            reservedOrderId: undefined,
          }
        : r
    );

    pushNotification(
      `${user.name} confirmed return of "${tx.resourceName}". Listing is Available again.`,
      tx.buyerEmail
    );
    logSiteActivity({
      action: 'borrow_request',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Seller confirmed return of rented "${tx.resourceName}" — restored to Available.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });

    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    broadcastUpdate('resources');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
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
    if (
      resource.status === 'Sold' ||
      resource.status === 'Paused' ||
      resource.status === 'Reserved' ||
      resource.status === 'Rented' ||
      resource.quantity <= 0
    ) {
      return res.status(400).json({ ok: false, error: 'This resource is not currently available.' });
    }
    if (
      resource.sellerId === user.id ||
      (resource.sellerEmail && resource.sellerEmail.toLowerCase() === user.email.toLowerCase())
    ) {
      return res.status(400).json({ ok: false, error: 'You cannot submit a request on your own listing.' });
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
    logSiteActivity({
      action: 'borrow_request',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: resource.name,
      detail: `Submitted ${type} request for "${resource.name}" (owner: ${resource.sellerName}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    logSiteActivity({
      action: 'borrow_request',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Updated ${tx.type} status -> ${status}${borrowStatus ? ` (${borrowStatus})` : ''}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.patch('/api/transactions/:id/return-check', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });
    if (!isParticipant(tx, user) && !isMainCreatorEmail(user.email)) {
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
    logSiteActivity({
      action: 'borrow_request',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Updated return inspection photo/check on "${tx.resourceName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('orders', [tx.buyerEmail || '', tx.sellerEmail || '']);
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.post('/api/transactions/:id/damage-fine', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const tx = campusState.transactions.find((t) => t.id === req.params.id);
    if (!tx) return res.status(404).json({ ok: false, error: 'Transaction not found.' });
    const isSeller = tx.sellerId === user.id || tx.sellerEmail?.toLowerCase() === user.email.toLowerCase();
    if (!isSeller && !isMainCreatorEmail(user.email)) {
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
    logSiteActivity({
      action: 'payment',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Charged return damage fine of ₹${fineAmount} on "${tx.resourceName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    logSiteActivity({
      action: 'mediation_message',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: tx.resourceName,
      detail: `Opened Mediation Hub case for "${tx.resourceName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('mediation', [newCase.buyerEmail, newCase.sellerEmail]);
    return res.json({ ok: true, mediationCase: newCase, state: buildScopedStateForUser(user) });
  });

  app.post('/api/mediations/:id/messages', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const mc = campusState.mediationCases.find((m) => m.id === req.params.id);
    if (!mc) return res.status(404).json({ ok: false, error: 'Mediation room not found.' });
    if (!isParticipant(mc, user) && !isMainCreatorEmail(user.email)) {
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
    logSiteActivity({
      action: 'mediation_message',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: mc.resourceName,
      detail:
        msgEntry.suggestedFineAmount !== undefined
          ? `Sent mediation message with proposed fine ₹${msgEntry.suggestedFineAmount}.`
          : `Sent mediation message on "${mc.resourceName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    logSiteActivity({
      action: 'mediation_message',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: mc.resourceName,
      detail: `Accepted mutual settlement fine of ₹${agreedFine} on "${mc.resourceName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
      authorEmail: user.email,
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
    logSiteActivity({
      action: 'post',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: title,
      detail: `Published community post "${title}" in ${newPost.channel}.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(user) });
  });

  app.patch('/api/posts/:id', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const postId = req.params.id;
    const existing = campusState.posts.find((p) => p.id === postId);
    if (!existing) return res.status(404).json({ ok: false, error: 'Post not found.' });

    const title = req.body?.title !== undefined ? String(req.body.title).trim() || existing.title : existing.title;
    const body = req.body?.body !== undefined ? String(req.body.body).trim() || existing.body : existing.body;
    const channel = req.body?.channel !== undefined ? String(req.body.channel) : existing.channel;

    campusState.posts = campusState.posts.map((p) =>
      p.id === postId ? { ...p, title, body, channel } : p
    );
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: title,
      detail: `Main Creator edited community post "${title}" (by ${existing.author}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
  });

  app.delete('/api/posts/:id', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const postId = req.params.id;
    const existing = campusState.posts.find((p) => p.id === postId);
    if (!existing) return res.status(404).json({ ok: false, error: 'Post not found.' });

    campusState.posts = campusState.posts.filter((p) => p.id !== postId);
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: existing.title,
      detail: `Main Creator deleted community post "${existing.title}" (by ${existing.author}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
  });

  app.delete('/api/posts/:id/comments/:commentId', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const postId = req.params.id;
    const commentId = req.params.commentId;
    const existing = campusState.posts.find((p) => p.id === postId);
    if (!existing) return res.status(404).json({ ok: false, error: 'Post not found.' });

    campusState.posts = campusState.posts.map((p) =>
      p.id === postId ? { ...p, comments: p.comments.filter((c) => c.id !== commentId) } : p
    );
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: existing.title,
      detail: `Main Creator deleted a comment on post "${existing.title}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('posts');
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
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
    const targetPost = campusState.posts.find((p) => p.id === req.params.id);
    campusState.posts = campusState.posts.map((p) =>
      p.id === req.params.id
        ? {
            ...p,
            comments: [
              ...p.comments,
              { id: `c-${Date.now()}`, author: `${user.name} (${user.department})`, authorEmail: user.email, text },
            ],
          }
        : p
    );
    logSiteActivity({
      action: 'comment',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: targetPost?.title || req.params.id,
      detail: `Commented on post "${targetPost?.title || req.params.id}": ${text.slice(0, 100)}`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    const label = query || `[Filter] Dept: ${department}, Cat: ${category}`;
    campusState.searchLogs = [
      {
        id: `srch-${Date.now()}`,
        userName: user.name,
        userEmail: user.email,
        query: label,
        department,
        category,
        timestamp: nowStamp(),
      },
      ...campusState.searchLogs,
    ].slice(0, 150);
    logSiteActivity({
      action: 'search',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target: label,
      detail: `Searched "${label}" (Dept: ${department}, Cat: ${category}).`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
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
    const user = req.authUser!;
    const target = String(req.body?.target || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (!target || !reason) return res.status(400).json({ ok: false, error: 'Target and reason required.' });
    campusState.reports = [{ id: `rep-${Date.now()}`, target, reason, status: 'Open' }, ...campusState.reports];
    logSiteActivity({
      action: 'report',
      actorEmail: user.email,
      actorName: user.name,
      actorDept: user.department,
      target,
      detail: `Filed moderation report on "${target}": ${reason}`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/reports/:id/resolve', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const report = campusState.reports.find((r) => r.id === req.params.id);
    campusState.reports = campusState.reports.map((r) =>
      r.id === req.params.id ? { ...r, status: 'Resolved' } : r
    );
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: report?.target || req.params.id,
      detail: `Main Creator resolved moderation report "${report?.target || req.params.id}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    return res.json({ ok: true, reports: campusState.reports, state: buildScopedStateForUser(actor) });
  });

  app.post('/api/categories', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const trimmed = String(req.body?.name || '').trim();
    if (!trimmed) return res.status(400).json({ ok: false, error: 'Category name is required.' });
    if (!campusState.categories.includes(trimmed)) {
      campusState.categories = [...campusState.categories, trimmed];
      logSiteActivity({
        action: 'admin_action',
        actorEmail: actor.email,
        actorName: actor.name,
        actorDept: actor.department,
        target: trimmed,
        detail: `Main Creator added category "${trimmed}".`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      broadcastUpdate('categories');
    }
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
  });

  app.delete('/api/categories/:name', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const targetName = decodeURIComponent(String(req.params.name || '')).trim();
    if (!targetName) return res.status(400).json({ ok: false, error: 'Category name is required.' });
    campusState.categories = campusState.categories.filter((c) => c !== targetName);
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: targetName,
      detail: `Main Creator deleted category "${targetName}".`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('categories');
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
  });

  app.post('/api/announcement', requireAdmin, (req: AuthedRequest, res) => {
    const actor = req.authUser!;
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ ok: false, error: 'Announcement text is required.' });
    campusState.announcement = text;
    logSiteActivity({
      action: 'admin_action',
      actorEmail: actor.email,
      actorName: actor.name,
      actorDept: actor.department,
      target: 'Announcement Banner',
      detail: `Main Creator updated campus announcement banner.`,
      ip: extractClientIp(req),
      deviceLabel: extractDeviceLabel(req),
    });
    persistState();
    broadcastUpdate('announcement');
    return res.json({ ok: true, state: buildScopedStateForUser(actor) });
  });

  // --- AI Routes (Server-side Gemini API) ---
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

  app.post('/api/ai/recognize-image', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const imageInput = String(req.body?.imageBase64 || '');
      const fallbackMime = String(req.body?.mimeType || 'image/jpeg');
      const allowedCategories =
        Array.isArray(req.body?.categories) && req.body.categories.length > 0
          ? (req.body.categories as string[])
          : campusState.categories;

      const parsedImage = parseDataUrlOrLocalAsset(imageInput, assetRootDir, fallbackMime);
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

  app.post('/api/ai/compare-return', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const resourceName = String(req.body?.resourceName || 'Borrowed / Rented Resource');
      const handoverNotes = String(req.body?.handoverNotes || '');
      const originalInput = String(req.body?.originalImage || '');
      const returnInput = String(req.body?.returnImage || '');

      const originalImg = parseDataUrlOrLocalAsset(originalInput, assetRootDir);
      const returnImg = parseDataUrlOrLocalAsset(returnInput, assetRootDir);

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
        'Payment Policy: Online payments (UPI/QR/cards) are currently disabled and coming soon. All campus purchases, rentals, and damage settlements currently use Cash on Campus Handover or Mutual Deal (Settle with Owner).',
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

  // --- NETWORK SECURITY & DIAGNOSTICS MODULE (Authenticated + Admin RBAC) ---
  function requireNetworkAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
    requireAuth(req, res, () => {
      if (!req.authUser || !isMainCreatorEmail(req.authUser.email)) {
        logSecurityEvent({
          userEmail: req.authUser?.email || 'unknown',
          target: req.originalUrl,
          eventType: 'UNAUTHORIZED_ADMIN',
          severity: 'HIGH',
          detail: 'Non-admin account attempted to access Main Creator network diagnostics controls.',
        });
        return res.status(403).json({ ok: false, error: 'Forbidden: Main Creator admin privileges required.' });
      }
      next();
    });
  }

  app.get('/api/network/summary', requireAuth, (req: AuthedRequest, res) => {
    try {
      const summary = getDashboardSummaryForUser(req.authUser!);
      return res.json({ ok: true, summary, portCatalog: ALLOWED_PORT_CATALOG });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load network diagnostics summary.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.post('/api/network/firewall-test', requireAuth, async (req: AuthedRequest, res) => {
    const target = String(req.body?.target || '').trim();
    const user = req.authUser!;
    const rl = checkProbeRateLimit(user.email, target);
    if (!rl.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Rate limit exceeded. Please wait ${rl.retryAfterSec || 15}s before running another diagnostic probe.`,
      });
    }
    try {
      const ports = Array.isArray(req.body?.ports) ? req.body.ports.map((p: unknown) => Number(p)) : undefined;
      const result = await runFirewallDiagnostic({ target, ports, user });
      logSiteActivity({
        action: 'network_diagnostic',
        actorEmail: user.email,
        actorName: user.name,
        actorDept: user.department,
        target,
        detail: `Ran Firewall Diagnostic on ${target} -> ${result.status}.`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      return res.json({ ok: true, result, summary: getDashboardSummaryForUser(user) });
    } catch (err) {
      if (err instanceof TargetSecurityError) {
        logSecurityEvent({
          userEmail: user.email,
          target,
          eventType: err.code,
          severity: err.code === 'SSRF_BLOCKED' ? 'HIGH' : 'MEDIUM',
          detail: err.message,
        });
        return res.status(400).json({ ok: false, error: err.message, code: err.code });
      }
      const msg = err instanceof Error ? err.message : 'Firewall diagnostic probe failed.';
      return res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/network/dns-lookup', requireAuth, async (req: AuthedRequest, res) => {
    const domain = String(req.body?.domain || '').trim();
    const user = req.authUser!;
    const rl = checkProbeRateLimit(user.email, domain);
    if (!rl.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Rate limit exceeded. Please wait ${rl.retryAfterSec || 15}s before running another lookup.`,
      });
    }
    try {
      const recordTypes = Array.isArray(req.body?.recordTypes) ? req.body.recordTypes : undefined;
      const resolver =
        req.body?.resolver === 'google' || req.body?.resolver === 'quad9' ? req.body.resolver : 'cloudflare';
      const result = await runDnsResolution({ domain, recordTypes, resolver, user });
      logSiteActivity({
        action: 'network_diagnostic',
        actorEmail: user.email,
        actorName: user.name,
        actorDept: user.department,
        target: domain,
        detail: `Ran DNS Lookup on ${domain} via ${resolver} -> ${result.status}.`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      return res.json({ ok: true, result, summary: getDashboardSummaryForUser(user) });
    } catch (err) {
      if (err instanceof TargetSecurityError) {
        logSecurityEvent({
          userEmail: user.email,
          target: domain,
          eventType: err.code,
          severity: err.code === 'SSRF_BLOCKED' ? 'HIGH' : 'MEDIUM',
          detail: err.message,
        });
        return res.status(400).json({ ok: false, error: err.message, code: err.code });
      }
      const msg = err instanceof Error ? err.message : 'DNS resolution lookup failed.';
      return res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/network/dns-performance', requireAuth, async (req: AuthedRequest, res) => {
    const domain = String(req.body?.domain || '').trim();
    const user = req.authUser!;
    const rl = checkProbeRateLimit(user.email, domain);
    if (!rl.allowed) {
      return res.status(429).json({
        ok: false,
        error: `Rate limit exceeded. Please wait ${rl.retryAfterSec || 15}s before running another benchmark.`,
      });
    }
    try {
      const recordType = typeof req.body?.recordType === 'string' ? req.body.recordType : 'A';
      const result = await runDnsPerformance({
        domain,
        recordType: recordType as Parameters<typeof runDnsPerformance>[0]['recordType'],
        user,
      });
      logSiteActivity({
        action: 'network_diagnostic',
        actorEmail: user.email,
        actorName: user.name,
        actorDept: user.department,
        target: domain,
        detail: `Ran DNS Performance Benchmark on ${domain} (${recordType}).`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      return res.json({ ok: true, result, summary: getDashboardSummaryForUser(user) });
    } catch (err) {
      if (err instanceof TargetSecurityError) {
        logSecurityEvent({
          userEmail: user.email,
          target: domain,
          eventType: err.code,
          severity: err.code === 'SSRF_BLOCKED' ? 'HIGH' : 'MEDIUM',
          detail: err.message,
        });
        return res.status(400).json({ ok: false, error: err.message, code: err.code });
      }
      const msg = err instanceof Error ? err.message : 'DNS performance benchmark failed.';
      return res.status(400).json({ ok: false, error: msg });
    }
  });

  app.post('/api/network/history', requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const body = req.body || {};
      const kind = body.kind;
      if (kind !== 'firewall' && kind !== 'dns' && kind !== 'dns-performance') {
        return res.status(400).json({ ok: false, error: 'Invalid test history kind.' });
      }
      if (!body.payload || typeof body.payload !== 'object') {
        return res.status(400).json({ ok: false, error: 'Missing test result payload.' });
      }
      const saved = saveUserTestHistory({
        user,
        kind,
        target: String(body.target || ''),
        overallStatus: body.overallStatus || 'PASS',
        summaryMetric: String(body.summaryMetric || ''),
        latencyMs: typeof body.latencyMs === 'number' ? body.latencyMs : null,
        payload: body.payload,
      });
      return res.json({ ok: true, saved, summary: getDashboardSummaryForUser(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save test history.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/network/history/:id', requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const isAdmin = isMainCreatorEmail(user.email);
      const removed = deleteUserTestHistory(String(req.params.id || ''), user, isAdmin);
      if (!removed) {
        return res.status(404).json({ ok: false, error: 'History item not found or unauthorized.' });
      }
      return res.json({ ok: true, summary: getDashboardSummaryForUser(user) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete history item.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get('/api/network/admin/overview', requireNetworkAdmin, (_req: AuthedRequest, res) => {
    try {
      return res.json({ ok: true, overview: getAdminOverview(), portCatalog: ALLOWED_PORT_CATALOG });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load network admin overview.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  app.patch('/api/network/admin/config', requireNetworkAdmin, (req: AuthedRequest, res) => {
    try {
      const actor = req.authUser!;
      const config = updateAdminConfig(req.body || {});
      logSiteActivity({
        action: 'admin_action',
        actorEmail: actor.email,
        actorName: actor.name,
        actorDept: actor.department,
        target: 'Network Diagnostics Config',
        detail: `Main Creator updated network security diagnostic settings.`,
        ip: extractClientIp(req),
        deviceLabel: extractDeviceLabel(req),
      });
      persistState();
      return res.json({ ok: true, config, overview: getAdminOverview() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update network diagnostics config.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // API 404 fallback so unknown /api/* calls never silently return index.html
  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API endpoint not found.' });
  });

  if (options.attachErrorHandler !== false) {
    attachApiErrorHandler(app);
  }

  return app;
}
