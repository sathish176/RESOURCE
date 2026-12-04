import React, { useState, useEffect, useCallback } from 'react';
import {
  Megaphone,
  CheckCircle2,
  Trash2,
  Plus,
  Users,
  Search,
  ShoppingBag,
  Crown,
  Wallet,
  Pencil,
  Check,
  X,
  RefreshCw,
  Activity,
  Laptop,
  QrCode,
  XCircle,
} from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip } from 'recharts';
import { useApp } from '../context/AppContext';
import { ALL_CREATORS, DEPARTMENTS, getCreatorByEmail, MAIN_CREATOR } from '../data/mockData';
import type {
  AcademicYear,
  ActiveSessionInfo,
  CampusTransaction,
  DepartmentCode,
  LoginEvent,
  ModerationReport,
  PublicMetrics,
  RegisteredAccount,
  SearchLog,
  VisitorLog,
} from '../types';

interface AdminAnalyticsPayload {
  metrics: PublicMetrics;
  registeredAccounts: RegisteredAccount[];
  activeSessions: ActiveSessionInfo[];
  visitLogs: VisitorLog[];
  loginEvents: LoginEvent[];
  searchLogs: SearchLog[];
  transactions: CampusTransaction[];
  reports: ModerationReport[];
}

export default function AdminPage() {
  const {
    user,
    apiFetch,
    isMainCreator,
    setAuthModalOpen,
    publicMetrics,
    resources,
    categories,
    addCategory,
    transactions: contextTransactions,
    resolveReport,
    announcement,
    updateAnnouncement,
    departmentStats,
    updateResourceStatus,
    deleteResource,
    updateAccountDetails,
    confirmQrPayment,
    showToast,
  } = useApp();

  const [analytics, setAnalytics] = useState<AdminAnalyticsPayload | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const [verifyingOrderId, setVerifyingOrderId] = useState<string | null>(null);
  const [newAnnounce, setNewAnnounce] = useState(announcement);
  const [newCategory, setNewCategory] = useState('');
  const [editingEmail, setEditingEmail] = useState<string | null>(null);
  const [editAccForm, setEditAccForm] = useState<{
    name: string;
    regNo: string;
    department: DepartmentCode;
    academicYear: AcademicYear;
    semester: string;
    phone: string;
    whatsapp: string;
    greenPoints: number;
    verified: boolean;
    bio: string;
    password: string;
  } | null>(null);

  useEffect(() => {
    setNewAnnounce(announcement);
  }, [announcement]);

  const fetchAnalytics = useCallback(async () => {
    if (!user || !isMainCreator) return;
    setLoadingAnalytics(true);
    setAnalyticsError('');
    try {
      const resp = await apiFetch('/api/admin/analytics');
      const data = await resp.json();
      if (!resp.ok || !data?.ok) {
        setAnalyticsError(data?.error || 'Failed to load admin analytics.');
      } else {
        setAnalytics({
          metrics: data.metrics,
          registeredAccounts: data.registeredAccounts || [],
          activeSessions: data.activeSessions || [],
          visitLogs: data.visitLogs || [],
          loginEvents: data.loginEvents || [],
          searchLogs: data.searchLogs || [],
          transactions: data.transactions || [],
          reports: data.reports || [],
        });
      }
    } catch {
      setAnalyticsError('Network error while fetching live admin analytics.');
    } finally {
      setLoadingAnalytics(false);
    }
  }, [user, isMainCreator, apiFetch]);

  useEffect(() => {
    void fetchAnalytics();
  }, [fetchAnalytics, publicMetrics.activeLoggedInUsers, publicMetrics.totalRegisteredUsers, contextTransactions.length]);

  const startEditAccount = (acc: RegisteredAccount) => {
    if (editingEmail === acc.email) {
      setEditingEmail(null);
      setEditAccForm(null);
      return;
    }
    setEditingEmail(acc.email);
    setEditAccForm({
      name: acc.name,
      regNo: acc.regNo,
      department: acc.department,
      academicYear: acc.academicYear,
      semester: acc.semester,
      phone: acc.phone,
      whatsapp: acc.whatsapp,
      greenPoints: acc.greenPoints,
      verified: acc.verified,
      bio: acc.bio || '',
      password: '',
    });
  };

  if (!user || !isMainCreator) {
    return (
      <div className="pt-32 pb-20 max-w-2xl mx-auto px-4 text-center">
        <div className="glass-card-strong rounded-3xl p-8 space-y-5">
          <Crown className="w-11 h-11 text-amber-300 mx-auto" />
          <h1 className="text-2xl font-black text-white">Main Creator Exclusive Portal</h1>
          <p className="text-sm text-slate-300">
            Access to view all-user login analytics, member visits, search logs, buy/sell activities, and modify the website is restricted
            exclusively to the Main Creator: <strong className="text-amber-300">{MAIN_CREATOR.name}</strong> (
            <code className="text-teal-300">{MAIN_CREATOR.email}</code>).
          </p>
          <div className="p-4 rounded-2xl bg-[#0A081C] border border-white/10 text-left text-xs space-y-1.5">
            {ALL_CREATORS.map((c, idx) => (
              <div key={c.email} className="flex justify-between items-center py-1 border-b border-white/5 last:border-0">
                <span className="text-slate-200 font-semibold">
                  {idx + 1}. {c.name}{' '}
                  <span className={c.role === 'Main Creator' ? 'text-amber-300' : 'text-slate-400'}>
                    ({c.role})
                  </span>
                </span>
                <span className="font-mono-num text-purple-300">{c.email}</span>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="px-6 py-3 rounded-xl gradient-btn text-xs font-bold text-white"
          >
            Sign In as Main Creator ({MAIN_CREATOR.email})
          </button>
        </div>
      </div>
    );
  }

  const registeredAccounts = analytics?.registeredAccounts || [];
  const activeSessions = analytics?.activeSessions || [];
  const visitLogs = analytics?.visitLogs || [];
  const loginEvents = analytics?.loginEvents || [];
  const searchLogs = analytics?.searchLogs || [];
  const transactions = analytics?.transactions || contextTransactions;
  const reports = analytics?.reports || [];
  const metrics = analytics?.metrics || publicMetrics;

  const totalVisits = visitLogs.reduce((acc, v) => acc + v.visitCount, 0);
  const soldCount = resources.filter((r) => r.status === 'Sold').length;

  return (
    <div className="pt-28 pb-16 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">
      {/* Header */}
      <div className="glass-card-strong rounded-3xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-bold text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
            <Crown className="w-4 h-4" />
            Main Creator Exclusive · {MAIN_CREATOR.name} ({MAIN_CREATOR.email})
          </p>
          <h1 className="text-3xl font-black text-white mt-1">Main Creator Insights &amp; Website Controls</h1>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void fetchAnalytics()}
            disabled={loadingAnalytics}
            className="px-3.5 py-2 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/35 text-xs font-bold text-teal-200 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingAnalytics ? 'animate-spin' : ''}`} />
            Refresh Live Analytics
          </button>
          <div className="px-4 py-2 rounded-2xl bg-[#0A081C] border border-amber-400/30 text-xs">
            <span className="text-amber-200 font-semibold">
              Live database telemetry unlocked
            </span>
          </div>
        </div>
      </div>

      {analyticsError && (
        <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-400/40 text-xs text-rose-200">
          {analyticsError}
        </div>
      )}

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4 font-mono-num">
        {[
          { label: 'Total Registered Users', value: metrics.totalRegisteredUsers },
          { label: 'Active Signed-In Users', value: metrics.activeLoggedInUsers },
          { label: 'Active Device Sessions', value: metrics.totalActiveSessions },
          { label: 'Total Member Visits', value: totalVisits },
          { label: 'Live Searches Logged', value: searchLogs.length },
          { label: 'Sold / Total Txs', value: `${soldCount} / ${transactions.length}` },
        ].map((k) => (
          <div key={k.label} className="glass-card rounded-2xl p-5">
            <p className="text-2xl font-black text-white">{k.value}</p>
            <p className="text-xs text-slate-400 font-sans mt-1">{k.label}</p>
          </div>
        ))}
      </div>

      {/* Live Multi-User Sessions & Login/Logout Timeline */}
      <div className="grid lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-white flex items-center gap-2">
              <Laptop className="w-4 h-4 text-teal-300" /> Live Active Sessions Across Devices ({activeSessions.length})
            </h2>
            <span className="text-[11px] text-teal-300">{metrics.activeLoggedInUsers} unique users online</span>
          </div>
          <div className="space-y-2.5 max-h-72 overflow-y-auto">
            {activeSessions.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">No active sessions right now.</p>
            ) : (
              activeSessions.map((s) => (
                <div
                  key={s.sessionId}
                  className="p-3 rounded-xl bg-[#0A081C] border border-teal-400/20 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-bold text-white flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-teal-400 inline-block" />
                      {s.name} ({s.department})
                    </p>
                    <p className="text-teal-300 font-mono-num">{s.email}</p>
                    <p className="text-[11px] text-slate-400">{s.deviceLabel || 'Web Browser'}</p>
                  </div>
                  <div className="text-right font-mono-num">
                    <span className="px-2 py-0.5 rounded bg-teal-500/20 text-teal-200 font-bold text-[10px]">
                      ONLINE
                    </span>
                    <p className="text-[10px] text-slate-500 mt-1">In: {s.loginAt}</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="glass-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-300" /> Login, Logout &amp; Expiry Timeline ({loginEvents.length})
            </h2>
            <span className="text-[11px] text-slate-400">Every account &amp; device</span>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {loginEvents.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">No login/logout events logged yet.</p>
            ) : (
              loginEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="p-2.5 rounded-xl bg-[#0A081C] border border-white/10 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <p className="font-bold text-white flex items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] uppercase font-bold ${
                          ev.event === 'login'
                            ? 'bg-teal-500/20 text-teal-300'
                            : ev.event === 'register'
                            ? 'bg-purple-500/20 text-purple-200'
                            : ev.event === 'logout'
                            ? 'bg-amber-500/20 text-amber-200'
                            : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {ev.event}
                      </span>
                      {ev.name} ({ev.department})
                    </p>
                    <p className="text-slate-400 text-[11px] font-mono-num">
                      {ev.email} {ev.deviceLabel ? `· ${ev.deviceLabel}` : ''}
                    </p>
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono-num shrink-0">{ev.timestamp}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Creator Analytics 1: Exact Members Visited with Mail IDs + Search Logs */}
      <div className="grid lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-teal-300" /> Exact Members Logged In &amp; Visited ({visitLogs.length})
            </h2>
            <span className="text-[11px] text-slate-400">Visible to Main Creator only</span>
          </div>
          <div className="space-y-2.5 max-h-80 overflow-y-auto">
            {visitLogs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">No member visits logged yet.</p>
            ) : (
              visitLogs.map((v) => (
                <div key={v.email} className="p-3 rounded-xl bg-[#0A081C] border border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-bold text-white flex flex-wrap items-center gap-1.5">
                      <span>{v.name}</span>
                      <span className="text-purple-300">({v.department})</span>
                      {(() => {
                        const creator = getCreatorByEmail(v.email);
                        if (!creator) return null;
                        return (
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                              creator.role === 'Main Creator'
                                ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                                : 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                            }`}
                          >
                            {creator.role}
                          </span>
                        );
                      })()}
                    </p>
                    <p className="text-teal-300 font-mono-num">{v.email}</p>
                    {(v.phone || v.whatsapp) && (
                      <p className="text-[11px] text-slate-400 font-mono-num">
                        Ph: {v.phone || '-'} · WA: {v.whatsapp || '-'}
                      </p>
                    )}
                  </div>
                  <div className="text-right font-mono-num">
                    <span className="px-2.5 py-1 rounded-lg bg-purple-500/20 text-purple-200 font-bold">
                      {v.visitCount} {v.visitCount === 1 ? 'visit' : 'visits'}
                    </span>
                    <p className="text-[10px] text-slate-500 mt-1">{v.lastVisitedAt}</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="glass-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-white flex items-center gap-2">
              <Search className="w-4 h-4 text-purple-300" /> Exact Member Search Logs ({searchLogs.length})
            </h2>
            <span className="text-[11px] text-slate-400">Live query tracking</span>
          </div>
          <div className="space-y-2.5 max-h-80 overflow-y-auto">
            {searchLogs.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">
                No searches recorded yet. Queries from logged-in PSG iTech members appear here in real time.
              </p>
            ) : (
              searchLogs.map((s) => (
                <div key={s.id} className="p-3 rounded-xl bg-[#0A081C] border border-white/10 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-bold text-white">&ldquo;{s.query}&rdquo;</p>
                    <p className="text-slate-400">
                      Searched by <strong className="text-teal-300">{s.userName}</strong> ({s.userEmail})
                    </p>
                    <p className="text-[11px] text-purple-300">
                      Dept: {s.department || 'All'} · Cat: {s.category || 'All'}
                    </p>
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono-num shrink-0">{s.timestamp}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Creator Analytics 2: Complete Buy & Sell Ledger + Admin UPI Verification */}
      {(() => {
        const pendingVerificationTxs = transactions.filter(
          (tx) => tx.paymentStatus === 'Verification Pending' && tx.paymentOrderId
        );
        if (pendingVerificationTxs.length === 0) return null;
        return (
          <div className="glass-card rounded-3xl p-6 border border-amber-400/35 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-amber-200 flex items-center gap-2">
                <QrCode className="w-4 h-4 text-amber-300" /> UPI Payment Verification Queue ({pendingVerificationTxs.length})
              </h2>
              <span className="text-xs text-slate-300">Verify buyer UTR/RRN &amp; mark Paid or Failed</span>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              {pendingVerificationTxs.map((tx) => (
                <div key={tx.id} className="p-4 rounded-2xl bg-[#0A081C] border border-amber-400/30 text-xs space-y-2">
                  <div className="flex justify-between items-start gap-2">
                    <div>
                      <p className="font-bold text-white text-sm">{tx.resourceName}</p>
                      <p className="text-slate-300 mt-0.5">
                        Buyer: <strong>{tx.buyerName}</strong> → Seller: <strong>{tx.sellerName || tx.counterpartName}</strong>
                      </p>
                      <p className="text-teal-300 font-mono-num mt-0.5">
                        {tx.paymentMethod} · UTR: <strong>{tx.paymentReference || 'N/A'}</strong>
                      </p>
                    </div>
                    <span className="font-mono-num font-black text-teal-300 text-base">₹{tx.amount}</span>
                  </div>
                  {tx.paymentProofImage && (
                    <a
                      href={tx.paymentProofImage}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-[11px] text-teal-200 underline"
                    >
                      <img
                        src={tx.paymentProofImage}
                        alt="Buyer UPI Screenshot"
                        className="w-11 h-11 rounded-lg object-cover border border-teal-400/40"
                      />
                      View Payment Screenshot
                    </a>
                  )}
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={verifyingOrderId === tx.paymentOrderId}
                      onClick={async () => {
                        setVerifyingOrderId(tx.paymentOrderId || null);
                        const r = await confirmQrPayment({ orderId: tx.paymentOrderId!, confirmed: true });
                        setVerifyingOrderId(null);
                        if (r.ok) void fetchAnalytics();
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-extrabold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Verify &amp; Mark Paid
                    </button>
                    <button
                      type="button"
                      disabled={verifyingOrderId === tx.paymentOrderId}
                      onClick={async () => {
                        setVerifyingOrderId(tx.paymentOrderId || null);
                        const r = await confirmQrPayment({
                          orderId: tx.paymentOrderId!,
                          confirmed: false,
                          note: 'Payment could not be verified by Admin.',
                        });
                        setVerifyingOrderId(null);
                        if (r.ok) void fetchAnalytics();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-500/25 hover:bg-rose-500/40 text-rose-200 font-bold inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Mark Failed
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );
      })()}

      <div className="glass-card rounded-3xl p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-bold text-white flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-amber-300" /> Complete Campus Buy &amp; Sell Activity ({transactions.length})
          </h2>
          <span className="text-xs text-slate-400">Every item bought, sold, rented, swapped &amp; donated</span>
        </div>
        {transactions.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">
            No buy, sell, rent, borrow, or swap transactions yet.
          </p>
        ) : (
          <div className="grid md:grid-cols-2 gap-3 max-h-96 overflow-y-auto">
            {transactions.map((tx) => (
              <div key={tx.id} className="p-4 rounded-2xl bg-[#0A081C] border border-white/10 text-xs space-y-1.5">
                <div className="flex justify-between items-start gap-2">
                  <p className="font-bold text-white text-sm">
                    <span className="text-[10px] px-2 py-0.5 rounded bg-purple-500/25 text-purple-200 mr-2">{tx.type}</span>
                    {tx.resourceName}
                  </p>
                  <span className="font-mono-num font-black text-teal-300 shrink-0">
                    {tx.amount > 0 ? `₹${tx.amount}` : 'FREE'}
                  </span>
                </div>
                <p className="text-slate-300">
                  <strong>Buyer:</strong> {tx.buyerName || 'Student'} ({tx.buyerEmail || tx.toDept}) · Ph: {tx.buyerPhone || 'N/A'}
                </p>
                <p className="text-slate-300">
                  <strong>Seller:</strong> {tx.sellerName || tx.counterpartName} ({tx.sellerEmail || tx.fromDept}) · Ph: {tx.sellerPhone || 'N/A'}
                </p>
                {tx.paymentMethod && (
                  <p className="text-[11px] text-teal-300 flex flex-wrap items-center gap-1 font-mono-num">
                    <Wallet className="w-3 h-3" /> {tx.paymentMethod}{' '}
                    {tx.paymentReference ? `(UTR: ${tx.paymentReference})` : ''}{' '}
                    {tx.paymentStatus ? `· [${tx.paymentStatus}]` : ''}
                  </p>
                )}
                <div className="flex justify-between items-center text-[11px] pt-1">
                  <span className="text-amber-200 font-semibold">{tx.status}</span>
                  <span className="text-slate-500 font-mono-num">{tx.date}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Main Creator Website Modification Controls */}
      <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-400/35 text-xs text-amber-100 flex items-center gap-2">
        <Crown className="w-4 h-4 text-amber-300 shrink-0" />
        <span>
          <strong>Main Creator Modification Zone ({MAIN_CREATOR.name}):</strong> Only your account ({MAIN_CREATOR.email}) can edit site announcements, categories, student verifications, reports, and listings.
        </span>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-2xl p-6 space-y-3">
          <h2 className="font-bold text-white flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-teal-300" /> Update Top Campus Announcement Bar
          </h2>
          <div className="flex gap-2">
            <input
              value={newAnnounce}
              onChange={(e) => setNewAnnounce(e.target.value)}
              className="flex-1 px-3 py-2.5 rounded-xl bg-[#0A081C] border border-purple-400/25 text-xs text-white"
            />
            <button
              type="button"
              onClick={() => void updateAnnouncement(newAnnounce)}
              className="px-4 py-2.5 rounded-xl gradient-btn text-xs font-bold text-white whitespace-nowrap"
            >
              Update Banner
            </button>
          </div>
        </div>

        <div className="glass-card rounded-2xl p-6 space-y-3">
          <h2 className="font-bold text-white">Category Management ({categories.length})</h2>
          <div className="flex gap-2">
            <input
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              placeholder="Add new campus resource category..."
              className="flex-1 px-3 py-2.5 rounded-xl bg-[#0A081C] border border-purple-400/25 text-xs text-white"
            />
            <button
              type="button"
              onClick={() => {
                void addCategory(newCategory);
                setNewCategory('');
              }}
              className="px-4 py-2.5 rounded-xl bg-teal-500 text-slate-950 text-xs font-bold flex items-center gap-1"
            >
              <Plus className="w-4 h-4" /> Add
            </button>
          </div>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-2xl p-6 space-y-3">
          <h2 className="font-bold text-white">Registered PSG iTech Members ({registeredAccounts.length})</h2>
          {registeredAccounts.length === 0 ? (
            <p className="text-xs text-slate-400">No registered members yet.</p>
          ) : (
            registeredAccounts.map((acc) => {
              const isEditingThis = editingEmail === acc.email && editAccForm;
              return (
                <div key={acc.email} className="p-3 rounded-xl bg-[#0A081C] border border-white/10 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-white flex flex-wrap items-center gap-1.5">
                        <span>
                          {acc.name} ({acc.department} · {acc.academicYear})
                        </span>
                        {(() => {
                          const creator = getCreatorByEmail(acc.email);
                          if (!creator) return null;
                          return (
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
                                creator.role === 'Main Creator'
                                  ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                                  : 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                              }`}
                            >
                              {creator.role}
                            </span>
                          );
                        })()}
                      </p>
                      <p className="text-slate-400 font-mono-num">
                        {acc.email} · Reg: {acc.regNo} · {acc.greenPoints} GP
                      </p>
                      <p className="text-[11px] text-teal-300 font-mono-num">
                        Ph: {acc.phone} · WA: {acc.whatsapp}
                      </p>
                      <p className="text-[11px] text-slate-400 font-mono-num mt-0.5">
                        Seller UPI / QR:{' '}
                        {acc.payoutAccount?.upiVpa || acc.payoutAccount?.paymentQrImage ? (
                          <span className="text-teal-300 font-bold">
                            {acc.payoutAccount.upiVpa ? `UPI: ${acc.payoutAccount.upiVpa}` : ''}
                            {acc.payoutAccount.upiVpa && acc.payoutAccount.paymentQrImage ? ' · ' : ''}
                            {acc.payoutAccount.paymentQrImage ? 'QR Screenshot Active' : ''}
                          </span>
                        ) : (
                          'Not configured'
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => startEditAccount(acc)}
                        className="px-2.5 py-1.5 rounded-lg bg-purple-500/20 hover:bg-purple-500/35 text-purple-200 font-bold flex items-center gap-1"
                      >
                        {isEditingThis ? <X className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                        {isEditingThis ? 'Close' : 'Edit Details'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await updateAccountDetails(acc.email, { verified: !acc.verified });
                          if (ok) void fetchAnalytics();
                        }}
                        className={`px-3 py-1.5 rounded-lg font-bold ${
                          acc.verified ? 'bg-teal-500/20 text-teal-300' : 'bg-amber-500/20 text-amber-300'
                        }`}
                      >
                        {acc.verified ? 'Verified' : 'Verify Student'}
                      </button>
                    </div>
                  </div>

                  {isEditingThis && editAccForm && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const payload = {
                          ...editAccForm,
                          password: editAccForm.password.trim() || undefined,
                        };
                        const ok = await updateAccountDetails(acc.email, payload);
                        if (ok) {
                          setEditingEmail(null);
                          setEditAccForm(null);
                          void fetchAnalytics();
                        }
                      }}
                      className="p-3 rounded-xl bg-white/5 border border-purple-400/30 space-y-2"
                    >
                      <p className="text-[11px] font-bold text-amber-300">
                        Editing Account Details for {acc.email}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          required
                          value={editAccForm.name}
                          onChange={(e) => setEditAccForm({ ...editAccForm, name: e.target.value })}
                          placeholder="Full Name"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white"
                        />
                        <input
                          required
                          value={editAccForm.regNo}
                          onChange={(e) => setEditAccForm({ ...editAccForm, regNo: e.target.value })}
                          placeholder="Reg. No (e.g. 7155...)"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white font-mono-num"
                        />
                        <select
                          value={editAccForm.department}
                          onChange={(e) =>
                            setEditAccForm({ ...editAccForm, department: e.target.value as DepartmentCode })
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white"
                        >
                          {DEPARTMENTS.map((d) => (
                            <option key={d.code} value={d.code}>
                              {d.code} — {d.name}
                            </option>
                          ))}
                        </select>
                        <div className="grid grid-cols-2 gap-1.5">
                          <select
                            value={editAccForm.academicYear}
                            onChange={(e) =>
                              setEditAccForm({ ...editAccForm, academicYear: e.target.value as AcademicYear })
                            }
                            className="px-2 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white"
                          >
                            {(['1st Year', '2nd Year', '3rd Year', '4th Year'] as AcademicYear[]).map((y) => (
                              <option key={y}>{y}</option>
                            ))}
                          </select>
                          <select
                            value={editAccForm.semester}
                            onChange={(e) => setEditAccForm({ ...editAccForm, semester: e.target.value })}
                            className="px-2 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white"
                          >
                            {['Sem 1', 'Sem 2', 'Sem 3', 'Sem 4', 'Sem 5', 'Sem 6', 'Sem 7', 'Sem 8'].map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </select>
                        </div>
                        <input
                          required
                          type="tel"
                          value={editAccForm.phone}
                          onChange={(e) => setEditAccForm({ ...editAccForm, phone: e.target.value })}
                          placeholder="Phone Number"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white font-mono-num"
                        />
                        <input
                          required
                          type="tel"
                          value={editAccForm.whatsapp}
                          onChange={(e) => setEditAccForm({ ...editAccForm, whatsapp: e.target.value })}
                          placeholder="WhatsApp Number"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white font-mono-num"
                        />
                        <input
                          type="number"
                          min={0}
                          value={editAccForm.greenPoints}
                          onChange={(e) =>
                            setEditAccForm({ ...editAccForm, greenPoints: Number(e.target.value) })
                          }
                          placeholder="Green Points"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white font-mono-num"
                        />
                        <input
                          type="password"
                          minLength={6}
                          value={editAccForm.password}
                          onChange={(e) => setEditAccForm({ ...editAccForm, password: e.target.value })}
                          placeholder="New Password (leave blank to keep)"
                          className="px-2.5 py-1.5 rounded-lg bg-[#0A081C] border border-white/15 text-white"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editAccForm.verified}
                            onChange={(e) => setEditAccForm({ ...editAccForm, verified: e.target.checked })}
                            className="accent-teal-400"
                          />
                          Verified Member
                        </label>
                        <button
                          type="submit"
                          className="px-3.5 py-1.5 rounded-lg gradient-btn text-white font-bold flex items-center gap-1"
                        >
                          <Check className="w-3.5 h-3.5" /> Save Account Changes
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="glass-card rounded-2xl p-6 space-y-3">
          <h2 className="font-bold text-white">Report Moderation ({reports.length})</h2>
          {reports.length === 0 ? (
            <p className="text-xs text-slate-400">No open moderation reports.</p>
          ) : (
            reports.map((r) => (
              <div key={r.id} className="p-3 rounded-xl bg-[#0A081C] border border-white/10 flex items-center justify-between text-xs">
                <div>
                  <p className="font-bold text-white">{r.target}</p>
                  <p className="text-slate-400">{r.reason} · {r.status}</p>
                </div>
                {r.status === 'Open' ? (
                  <button
                    type="button"
                    onClick={async () => {
                      await resolveReport(r.id);
                      void fetchAnalytics();
                    }}
                    className="px-3 py-1.5 rounded-lg gradient-btn text-white font-bold flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Resolve
                  </button>
                ) : (
                  <span className="text-teal-300 font-bold">Resolved</span>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 glass-card rounded-2xl p-6">
          <h2 className="font-bold text-white mb-4">Department-wise Resource Distribution</h2>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={departmentStats}>
                <XAxis dataKey="code" stroke="#94a3b8" fontSize={11} />
                <YAxis stroke="#94a3b8" fontSize={11} allowDecimals={false} />
                <Tooltip contentStyle={{ backgroundColor: '#141132', border: '1px solid #7C3AED', borderRadius: 12 }} />
                <Bar dataKey="count" fill="#A855F7" radius={[6, 6, 0, 0]} name="Listings" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-6 glass-card rounded-2xl p-6">
          <h2 className="font-bold text-white mb-3">Listing Moderation ({resources.length})</h2>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {resources.map((r) => (
              <div key={r.id} className="p-2.5 rounded-xl bg-[#0A081C] border border-white/5 flex items-center justify-between gap-2 text-xs">
                <span className="truncate pr-2 text-slate-200">
                  [{r.department}] {r.name} — {r.status === 'Sold' ? 'SOLD' : r.price === 0 ? 'FREE' : `₹${r.price}`}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void updateResourceStatus(r.id, r.status === 'Sold' ? 'Available' : 'Sold')}
                    className="px-2 py-1 rounded bg-white/10 text-[11px] text-amber-200 hover:bg-white/20"
                  >
                    {r.status === 'Sold' ? 'Relist' : 'Mark Sold'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteResource(r.id)}
                    className="text-rose-400 hover:text-rose-300"
                    title="Remove listing"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

