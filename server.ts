import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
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
  AppNotification,
  CampusTransaction,
  CommunityPost,
  DirectMessage,
  ModerationReport,
  NegotiationOffer,
  RegisteredAccount,
  ResourceItem,
  ResourceRequest,
  SearchLog,
  StudentUser,
  VisitorLog,
} from './src/types/index.ts';

const GEMINI_MODEL = 'gemini-4-hydrogen';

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

  // Handle raw base64 without prefix if substantial
  if (!trimmed.startsWith('http') && !trimmed.startsWith('/') && trimmed.length > 100 && !trimmed.includes(' ')) {
    return { mimeType: fallbackMime, data: trimmed };
  }

  // Resolve bundled local asset path if referenced
  if (trimmed.startsWith('/src/') || trimmed.startsWith('/assets/')) {
    const cleanRel = trimmed.replace(/^\/+/, '');
    const candidates = [
      path.resolve(baseDir, cleanRel),
      path.resolve(baseDir, 'dist', cleanRel),
    ];
    for (const filePath of candidates) {
      if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
        const ext = path.extname(filePath).toLowerCase();
        const mimeType =
          ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        return {
          mimeType,
          data: fs.readFileSync(filePath).toString('base64'),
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

interface CampusState {
  registeredAccounts: RegisteredAccount[];
  visitLogs: VisitorLog[];
  resources: ResourceItem[];
  requests: ResourceRequest[];
  posts: CommunityPost[];
  categories: string[];
  transactions: CampusTransaction[];
  negotiations: NegotiationOffer[];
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

function createDefaultState(): CampusState {
  return {
    registeredAccounts: [],
    visitLogs: [],
    resources: [...INITIAL_RESOURCES],
    requests: [...INITIAL_REQUESTS],
    posts: [...INITIAL_POSTS],
    categories: [...CATEGORIES],
    transactions: [],
    negotiations: [],
    searchLogs: [],
    messages: [],
    notifications: [],
    reports: [],
    announcement: DEFAULT_ANNOUNCEMENT,
  };
}

function loadStateFromDisk(): CampusState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CampusState>;
      const base = createDefaultState();
      return {
        ...base,
        ...parsed,
        registeredAccounts: Array.isArray(parsed.registeredAccounts) ? parsed.registeredAccounts : [],
        visitLogs: Array.isArray(parsed.visitLogs) ? parsed.visitLogs : [],
        resources: Array.isArray(parsed.resources) ? parsed.resources : base.resources,
        requests: Array.isArray(parsed.requests) ? parsed.requests : base.requests,
        posts: Array.isArray(parsed.posts) ? parsed.posts : base.posts,
        categories:
          Array.isArray(parsed.categories) && parsed.categories.length > 0
            ? parsed.categories
            : base.categories,
        transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
        negotiations: Array.isArray(parsed.negotiations) ? parsed.negotiations : [],
        searchLogs: Array.isArray(parsed.searchLogs) ? parsed.searchLogs : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports : [],
        announcement: typeof parsed.announcement === 'string' ? parsed.announcement : base.announcement,
      };
    }
  } catch (err) {
    console.warn('[RE:SOURCE] Failed to read saved campus state, using defaults:', err);
  }
  return createDefaultState();
}

let campusState: CampusState = loadStateFromDisk();

function persistState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(campusState, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[RE:SOURCE] Failed to persist campus state:', err);
  }
}

function sanitizePublicState(state: CampusState): CampusState {
  return {
    ...state,
    registeredAccounts: state.registeredAccounts.map((acc) => ({
      ...acc,
      password: '',
    })),
  };
}

function toSessionUser(acc: RegisteredAccount): StudentUser {
  const { password: _pw, createdAt: _ca, ...sessionUser } = acc;
  return sessionUser;
}

function upsertVisitLog(student: StudentUser) {
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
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

function mergeByEmail<T extends { email: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    if (item?.email) {
      map.set(item.email.trim().toLowerCase(), item);
    }
  }
  for (const item of incoming) {
    if (!item?.email) continue;
    const key = item.email.trim().toLowerCase();
    if (!map.has(key)) {
      map.set(key, item);
    }
  }
  return Array.from(map.values());
}

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of existing) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of incoming) {
    if (item?.id && !map.has(item.id)) {
      map.set(item.id, item);
    }
  }
  return Array.from(map.values());
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, members: campusState.visitLogs.length, creators: ALL_CREATORS.length });
  });

  app.get('/api/campus-state', (_req, res) => {
    res.json({ ok: true, state: sanitizePublicState(campusState) });
  });

  // Merge any pre-existing client localStorage state on initial load without overwriting server records
  app.post('/api/campus-state/bootstrap', (req, res) => {
    const incoming = (req.body || {}) as Partial<CampusState>;
    let changed = false;

    if (Array.isArray(incoming.registeredAccounts) && incoming.registeredAccounts.length > 0) {
      const validIncoming = incoming.registeredAccounts.filter(
        (acc) => acc && acc.email && isPsgCollegeEmail(acc.email) && acc.password
      );
      const before = campusState.registeredAccounts.length;
      campusState.registeredAccounts = mergeByEmail(campusState.registeredAccounts, validIncoming);
      if (campusState.registeredAccounts.length !== before) changed = true;
    }

    if (Array.isArray(incoming.visitLogs) && incoming.visitLogs.length > 0) {
      const validVisits = incoming.visitLogs.filter((v) => v && v.email && isPsgCollegeEmail(v.email));
      const before = campusState.visitLogs.length;
      campusState.visitLogs = mergeByEmail(campusState.visitLogs, validVisits);
      if (campusState.visitLogs.length !== before) changed = true;
    }

    if (Array.isArray(incoming.resources) && incoming.resources.length > 0) {
      const before = campusState.resources.length;
      campusState.resources = mergeById(campusState.resources, incoming.resources);
      if (campusState.resources.length !== before) changed = true;
    }

    if (Array.isArray(incoming.requests) && incoming.requests.length > 0) {
      const before = campusState.requests.length;
      campusState.requests = mergeById(campusState.requests, incoming.requests);
      if (campusState.requests.length !== before) changed = true;
    }

    if (Array.isArray(incoming.posts) && incoming.posts.length > 0) {
      const before = campusState.posts.length;
      campusState.posts = mergeById(campusState.posts, incoming.posts);
      if (campusState.posts.length !== before) changed = true;
    }

    if (Array.isArray(incoming.transactions) && incoming.transactions.length > 0) {
      const before = campusState.transactions.length;
      campusState.transactions = mergeById(campusState.transactions, incoming.transactions);
      if (campusState.transactions.length !== before) changed = true;
    }

    if (Array.isArray(incoming.negotiations) && incoming.negotiations.length > 0) {
      const before = campusState.negotiations.length;
      campusState.negotiations = mergeById(campusState.negotiations, incoming.negotiations);
      if (campusState.negotiations.length !== before) changed = true;
    }

    if (changed) {
      persistState();
    }

    res.json({ ok: true, state: sanitizePublicState(campusState) });
  });

  app.post('/api/auth/register', (req, res) => {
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

    const creator = getCreatorByEmail(cleanEmail);
    const mainCreator = isMainCreatorEmail(cleanEmail);
    const phone = String(form.phone || '').trim();
    const whatsapp = String(form.whatsapp || '').trim() || phone;

    const newAcc: RegisteredAccount = {
      id: creator ? `creator-${cleanEmail.split('@')[0]}` : `stu-${Date.now()}`,
      name: String(form.name || '').trim() || creator?.name || cleanEmail.split('@')[0],
      email: cleanEmail,
      regNo: String(form.regNo || '').trim().toUpperCase() || cleanEmail.split('@')[0].toUpperCase(),
      password,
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
    campusState.registeredAccounts = [newAcc, ...campusState.registeredAccounts];
    upsertVisitLog(sessionUser);
    persistState();

    return res.json({
      ok: true,
      user: sessionUser,
      state: sanitizePublicState(campusState),
    });
  });

  app.post('/api/auth/login', (req, res) => {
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
        error: 'No account found with this PSG iTech email. Please click "Create Account / Set Password" first.',
      });
    }

    if (account.password !== password) {
      return res.status(401).json({
        ok: false,
        error: 'Incorrect password. Please check your password or use "Forgot Password".',
      });
    }

    const sessionUser = toSessionUser(account);
    upsertVisitLog(sessionUser);
    persistState();

    return res.json({
      ok: true,
      user: sessionUser,
      state: sanitizePublicState(campusState),
    });
  });

  app.post('/api/auth/request-reset', (req, res) => {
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
    const code = String(Math.floor(100000 + Math.random() * 900000));
    return res.json({ ok: true, code });
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const email = String(req.body?.email || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!isPsgCollegeEmail(email)) {
      return res.status(400).json({ ok: false, error: 'Invalid PSG iTech email.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ ok: false, error: 'New password must be at least 6 characters long.' });
    }
    const cleanEmail = email.trim().toLowerCase();
    const idx = campusState.registeredAccounts.findIndex((acc) => acc.email.toLowerCase() === cleanEmail);
    if (idx < 0) {
      return res.status(404).json({ ok: false, error: 'Account not found.' });
    }
    campusState.registeredAccounts[idx] = {
      ...campusState.registeredAccounts[idx],
      password: newPassword,
    };
    persistState();
    return res.json({ ok: true });
  });

  app.post('/api/auth/update-account', (req, res) => {
    const targetEmail = String(req.body?.targetEmail || '').trim().toLowerCase();
    const actorEmail = String(req.body?.actorEmail || '').trim().toLowerCase();
    const updates = (req.body?.updates || {}) as Partial<RegisteredAccount>;

    if (!targetEmail || !actorEmail) {
      return res.status(400).json({ ok: false, error: 'Missing account email.' });
    }

    const actorIsMain = isMainCreatorEmail(actorEmail);
    const isSelf = actorEmail === targetEmail;
    if (!actorIsMain && !isSelf) {
      return res.status(403).json({ ok: false, error: 'Forbidden' });
    }

    campusState.registeredAccounts = campusState.registeredAccounts.map((acc) => {
      if (acc.email.toLowerCase() !== targetEmail) return acc;
      return {
        ...acc,
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.regNo !== undefined ? { regNo: updates.regNo } : {}),
        ...(updates.department !== undefined ? { department: updates.department } : {}),
        ...(updates.academicYear !== undefined ? { academicYear: updates.academicYear } : {}),
        ...(updates.semester !== undefined ? { semester: updates.semester } : {}),
        ...(updates.phone !== undefined ? { phone: updates.phone } : {}),
        ...(updates.whatsapp !== undefined ? { whatsapp: updates.whatsapp } : {}),
        ...(updates.bio !== undefined ? { bio: updates.bio } : {}),
        ...(actorIsMain && updates.greenPoints !== undefined ? { greenPoints: updates.greenPoints } : {}),
        ...(actorIsMain && updates.verified !== undefined ? { verified: updates.verified } : {}),
        ...(updates.password && updates.password.trim().length >= 6
          ? { password: updates.password.trim() }
          : {}),
      };
    });

    campusState.visitLogs = campusState.visitLogs.map((v) => {
      if (v.email.toLowerCase() !== targetEmail) return v;
      return {
        ...v,
        ...(updates.name !== undefined ? { name: updates.name } : {}),
        ...(updates.department !== undefined ? { department: updates.department } : {}),
        ...(updates.phone !== undefined ? { phone: updates.phone } : {}),
        ...(updates.whatsapp !== undefined ? { whatsapp: updates.whatsapp } : {}),
      };
    });

    persistState();
    return res.json({ ok: true, state: sanitizePublicState(campusState) });
  });

  // Update shared collections without dropping server-side accounts or visit logs
  app.put('/api/campus-state', (req, res) => {
    const incoming = (req.body || {}) as Partial<CampusState>;
    if (Array.isArray(incoming.resources)) campusState.resources = incoming.resources;
    if (Array.isArray(incoming.requests)) campusState.requests = incoming.requests;
    if (Array.isArray(incoming.posts)) campusState.posts = incoming.posts;
    if (Array.isArray(incoming.categories)) campusState.categories = incoming.categories;
    if (Array.isArray(incoming.transactions)) campusState.transactions = incoming.transactions;
    if (Array.isArray(incoming.negotiations)) campusState.negotiations = incoming.negotiations;
    if (Array.isArray(incoming.searchLogs)) campusState.searchLogs = incoming.searchLogs;
    if (Array.isArray(incoming.messages)) campusState.messages = incoming.messages;
    if (Array.isArray(incoming.notifications)) campusState.notifications = incoming.notifications;
    if (Array.isArray(incoming.reports)) campusState.reports = incoming.reports;
    if (typeof incoming.announcement === 'string') campusState.announcement = incoming.announcement;

    persistState();
    return res.json({ ok: true, state: sanitizePublicState(campusState) });
  });

  // 1. AI Smart Resource Matching across all 10 PSG iTech departments
  app.post('/api/ai/smart-match', async (req, res) => {
    try {
      const query = String(req.body?.query || '').trim();
      const userDept = String(req.body?.department || 'All');
      const userYear = String(req.body?.academicYear || 'All');
      const clientResources = Array.isArray(req.body?.resources)
        ? (req.body.resources as ResourceItem[])
        : campusState.resources;

      if (!query) {
        return res.status(400).json({ ok: false, error: 'Please describe what academic or lab resource you need.' });
      }

      const availableItems = clientResources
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
  app.post('/api/ai/recognize-image', async (req, res) => {
    try {
      const imageInput = String(req.body?.imageBase64 || '');
      const fallbackMime = String(req.body?.mimeType || 'image/jpeg');
      const allowedCategories = Array.isArray(req.body?.categories) && req.body.categories.length > 0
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
          detectedItems: Array.isArray(result.detectedItems)
            ? result.detectedItems.map(String).slice(0, 8)
            : [],
          conditionNotes: String(result.conditionNotes || 'Inspected from uploaded image.'),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Image Recognition failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // 3. AI Smart Borrowing & Returning Verification (Handover Photo vs Returned Photo)
  app.post('/api/ai/compare-return', async (req, res) => {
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
            parsed.suggestedMutualFineRange || (returnedAsGiven ? '₹0 (No damage)' : 'Mutually agreed between buyer & seller')
          ),
          checkedAt: new Date().toISOString().replace('T', ' ').slice(0, 16),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Return Inspection failed.';
      return res.status(500).json({ ok: false, error: msg });
    }
  });

  // 4. Multi-Turn Gemini Campus Chatbot (Campus Advisor + Fast Helper)
  app.post('/api/ai/chat', async (req, res) => {
    try {
      const message = String(req.body?.message || '').trim();
      const roleId = req.body?.roleId === 'fast' ? 'fast' : 'advisor';
      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const userContext = (req.body?.userContext || {}) as {
        name?: string;
        department?: string;
        academicYear?: string;
      };
      const clientResources = Array.isArray(req.body?.resources)
        ? (req.body.resources as ResourceItem[])
        : campusState.resources;

      if (!message) {
        return res.status(400).json({ ok: false, error: 'Please enter a message to send to the assistant.' });
      }

      const model = roleId === 'fast' ? 'gemini-3.1-flash-lite' : GEMINI_MODEL;

      const availableCatalog = clientResources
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
        'Rental & Damage Policy: All rentals, borrows, returns, and any damage or missing-part fines are settled mutually and directly between the buyer/borrower and seller/owner. Users must resolve disputes directly with each other and must NOT complain to the website or website creators.',
        'Useful Platform Pages: Marketplace (/marketplace), Upload & AI Image Recognition (/upload), Rent & Borrow + AI Return Check (/borrow), Exchange (/exchange), Donate (/donate), and Three.js 3D Kit Condition Lab (/3d-inspector).',
        `Current Signed-In Student: Name=${userContext.name || 'PSG iTech Student'}, Department=${userContext.department || 'General'}, Year=${userContext.academicYear || 'All'}.`,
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

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`RE:SOURCE PSG iTech server running on http://0.0.0.0:${port}`);
  });
}

startServer();
