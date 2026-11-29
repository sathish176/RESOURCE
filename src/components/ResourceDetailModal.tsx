import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  X,
  BadgeCheck,
  Heart,
  Send,
  ShieldAlert,
  TrendingDown,
  Star,
  Layers,
  Handshake,
  CalendarClock,
  Phone,
  MessageCircle,
  CheckCircle2,
  Smartphone,
  CreditCard,
  Landmark,
  Wallet,
  Video,
  Box,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { formatWhatsAppLink } from '../data/mockData';
import type { PaymentMethod, ResourceItem } from '../types';

interface ResourceDetailModalProps {
  item: ResourceItem | null;
  onClose: () => void;
}

const RENT_PERIODS = [
  { label: '1 Week (7 Days)', weeks: 1 },
  { label: '2 Weeks (14 Days)', weeks: 2 },
  { label: '1 Month (4 Weeks)', weeks: 4 },
  { label: '1 Semester (12 Weeks)', weeks: 12 },
];

const PAYMENT_OPTIONS: Array<{
  method: PaymentMethod;
  tag: string;
  group: 'upi' | 'card' | 'bank' | 'cash';
}> = [
  { method: 'Google Pay (GPay)', tag: 'UPI Instant', group: 'upi' },
  { method: 'PhonePe', tag: 'UPI Instant', group: 'upi' },
  { method: 'Paytm', tag: 'UPI / Wallet', group: 'upi' },
  { method: 'BHIM / Other UPI', tag: 'Any UPI App', group: 'upi' },
  { method: 'Credit / Debit Card', tag: 'Visa / RuPay / MC', group: 'card' },
  { method: 'Net Banking', tag: 'All Indian Banks', group: 'bank' },
  { method: 'Cash on Campus Handover', tag: 'Pay in Person', group: 'cash' },
  { method: 'Mutual Deal (Settle with Owner)', tag: 'Buyer ↔ Owner Mutual', group: 'cash' },
];

const BANKS = [
  'State Bank of India (SBI)',
  'HDFC Bank',
  'ICICI Bank',
  'Axis Bank',
  'Indian Bank',
  'Canara Bank',
  'Karur Vysya Bank (KVB)',
];

export default function ResourceDetailModal({ item, onClose }: ResourceDetailModalProps) {
  const {
    user,
    resources,
    wishlist,
    toggleWishlist,
    createTransaction,
    submitNegotiation,
    sendMessage,
    addReport,
    addReview,
    trackView,
    updateResourceStatus,
    showToast,
  } = useApp();

  const [activeMediaIdx, setActiveMediaIdx] = useState(0);
  const [imgError, setImgError] = useState(false);
  const [msgText, setMsgText] = useState('');
  const [reviewText, setReviewText] = useState('');
  const [reviewRating, setReviewRating] = useState(5);
  const [counterOffer, setCounterOffer] = useState('');
  const [negOpen, setNegOpen] = useState(false);
  const [negPrice, setNegPrice] = useState<number>(0);
  const [negNote, setNegNote] = useState('');
  const [selectedWeeks, setSelectedWeeks] = useState<number>(1);
  const [rentMutualNote, setRentMutualNote] = useState('');
  const [rentReturnDate, setRentReturnDate] = useState('');
  const [damageFineAgreed, setDamageFineAgreed] = useState(true);
  const [buyerPhone, setBuyerPhone] = useState(user?.phone || '');
  const [buyerWhatsapp, setBuyerWhatsapp] = useState(user?.whatsapp || '');

  // Online Payment State
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('Google Pay (GPay)');
  const [upiId, setUpiId] = useState('');
  const [cardLast4, setCardLast4] = useState('');
  const [cardHolder, setCardHolder] = useState(user?.name || '');
  const [selectedBank, setSelectedBank] = useState(BANKS[0]);

  // Always read latest version of the resource from context so status/reviews update immediately
  const liveItem = item ? resources.find((r) => r.id === item.id) || item : null;

  useEffect(() => {
    if (item) {
      setActiveMediaIdx(0);
      setImgError(false);
      setNegOpen(false);
      setNegPrice(item.price > 0 ? Math.max(50, Math.round(item.price * 0.85)) : 0);
      setNegNote('');
      setSelectedWeeks(1);
      setRentMutualNote('');
      setRentReturnDate('');
      setDamageFineAgreed(true);
      setBuyerPhone(user?.phone || '');
      setBuyerWhatsapp(user?.whatsapp || '');
      setPaymentMethod(item.action === 'Rent' ? 'Mutual Deal (Settle with Owner)' : 'Google Pay (GPay)');
      setUpiId('');
      setCardLast4('');
      setCardHolder(user?.name || '');
      trackView(item.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  if (!liveItem) return null;

  const isSold = liveItem.status === 'Sold';
  const isOwner = Boolean(user && liveItem.sellerId === user.id);
  const isWishlisted = wishlist.includes(liveItem.id);
  const savings =
    liveItem.originalPrice > 0 && liveItem.action === 'Sell'
      ? Math.max(0, liveItem.originalPrice - liveItem.price)
      : 0;
  const mediaList = [
    ...liveItem.images.map((src) => ({ type: 'image' as const, src })),
    ...(liveItem.videos || []).map((src) => ({ type: 'video' as const, src })),
  ];
  const activeMedia = mediaList[activeMediaIdx] || mediaList[0];
  const rentPeriod = RENT_PERIODS.find((p) => p.weeks === selectedWeeks) || RENT_PERIODS[0];
  const totalRentCost = liveItem.action === 'Rent' ? liveItem.price * rentPeriod.weeks : 0;
  const damageFineAmount = liveItem.damageFineAmount || 300;
  const needsPayment = !isSold && (liveItem.action === 'Sell' || liveItem.action === 'Rent') && liveItem.price > 0;
  const selectedPaymentMeta = PAYMENT_OPTIONS.find((p) => p.method === paymentMethod) || PAYMENT_OPTIONS[0];

  const handlePrimaryAction = () => {
    const txType = liveItem.action === 'Sell' ? 'Purchase' : liveItem.action;
    if (txType === 'Rent' && !damageFineAgreed) {
      showToast('Please accept the rental damage fine policy before booking.', 'error');
      return;
    }
    let paymentReference: string | undefined;

    if (needsPayment) {
      if (selectedPaymentMeta.group === 'upi') {
        const cleanUpi = upiId.trim();
        if (cleanUpi && !cleanUpi.includes('@')) {
          showToast('Enter a valid UPI ID (e.g. yourname@okicici) or leave blank for instant app intent.', 'error');
          return;
        }
        paymentReference = cleanUpi ? `${paymentMethod.split(' ')[0].toUpperCase()} (${cleanUpi})` : `UPI-${Date.now().toString().slice(-6)}`;
      } else if (selectedPaymentMeta.group === 'card') {
        const digits = cardLast4.replace(/\D/g, '');
        if (digits.length > 0 && digits.length < 4) {
          showToast('Please enter the last 4 digits of your card.', 'error');
          return;
        }
        paymentReference = digits ? `CARD •••• ${digits.slice(-4)}` : `CARD-${Date.now().toString().slice(-6)}`;
      } else if (selectedPaymentMeta.group === 'bank') {
        paymentReference = `${selectedBank.split('(')[0].trim()} · NB-${Date.now().toString().slice(-5)}`;
      } else {
        paymentReference = paymentMethod;
      }
    }

    createTransaction(liveItem, txType, {
      counterOffer: liveItem.action === 'Exchange' ? counterOffer || 'Open to matching item' : undefined,
      rentDuration: liveItem.action === 'Rent' ? rentPeriod.label : undefined,
      returnDate: liveItem.action === 'Rent' && rentReturnDate ? rentReturnDate : undefined,
      note: liveItem.action === 'Rent' && rentMutualNote.trim() ? rentMutualNote.trim() : undefined,
      totalAmount: liveItem.action === 'Rent' ? totalRentCost : undefined,
      buyerPhone,
      buyerWhatsapp,
      paymentMethod: needsPayment ? paymentMethod : undefined,
      paymentReference,
    });
    if (txType !== 'Purchase') {
      onClose();
    }
  };

  const handleNegotiateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const ok = submitNegotiation(liveItem, negPrice, negNote, buyerPhone, buyerWhatsapp);
    if (ok) {
      setNegOpen(false);
      setNegNote('');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        className="w-full max-w-4xl glass-card-strong rounded-3xl overflow-hidden relative my-8"
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 z-10 p-2 rounded-full bg-black/60 text-white hover:bg-purple-600 transition"
          aria-label="Close resource details"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="grid md:grid-cols-2">
          {/* Left Gallery */}
          <div className="bg-[#0B091D] flex flex-col justify-between p-4 gap-3">
            <div className="relative h-64 sm:h-80 rounded-2xl overflow-hidden bg-[#110E28]">
              {activeMedia?.type === 'video' ? (
                <video
                  src={activeMedia.src}
                  controls
                  playsInline
                  className="w-full h-full object-contain bg-black"
                />
              ) : !imgError && activeMedia?.src ? (
                <img
                  src={activeMedia.src}
                  alt={liveItem.name}
                  referrerPolicy="no-referrer"
                  onError={() => setImgError(true)}
                  className={`w-full h-full object-cover ${isSold ? 'grayscale-[45%]' : ''}`}
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-slate-300">
                  <Layers className="w-10 h-10 text-teal-400 mb-2" />
                  <span className="text-sm font-semibold">{liveItem.name}</span>
                </div>
              )}
              {isSold && (
                <div className="absolute top-3 left-3 px-3.5 py-1 rounded-full bg-rose-600 text-white text-xs font-black tracking-wider uppercase shadow-lg">
                  SOLD OUT
                </div>
              )}
            </div>
            {mediaList.length > 1 && (
              <div className="flex flex-wrap gap-2">
                {mediaList.map((m, idx) => (
                  <button
                    type="button"
                    key={`${m.type}-${idx}`}
                    onClick={() => {
                      setActiveMediaIdx(idx);
                      setImgError(false);
                    }}
                    className={`relative w-16 h-12 rounded-xl overflow-hidden border transition ${
                      activeMediaIdx === idx ? 'border-purple-400' : 'border-white/10 opacity-65 hover:opacity-100'
                    }`}
                  >
                    {m.type === 'video' ? (
                      <div className="w-full h-full bg-black flex flex-col items-center justify-center text-teal-300">
                        <Video className="w-4 h-4" />
                        <span className="text-[8px] font-bold mt-0.5">VIDEO</span>
                      </div>
                    ) : (
                      <img
                        src={m.src}
                        alt={`${liveItem.name} view ${idx + 1}`}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* Seller Direct Contact Card (Phone & WhatsApp) */}
            <div className="p-3.5 rounded-2xl bg-[#12102E] border border-teal-400/25 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-teal-300">Seller Contact Details</span>
                <span className="text-slate-400">
                  {liveItem.sellerName} ({liveItem.department})
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {liveItem.sellerPhone ? (
                  <a
                    href={`tel:${liveItem.sellerPhone.replace(/\s+/g, '')}`}
                    className="flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-purple-500/20 hover:bg-purple-500/35 border border-purple-400/30 text-white font-semibold flex items-center justify-center gap-1.5 font-mono-num"
                  >
                    <Phone className="w-3.5 h-3.5 text-purple-300" /> {liveItem.sellerPhone}
                  </a>
                ) : (
                  <span className="text-slate-400">Phone on request</span>
                )}
                {(liveItem.sellerWhatsapp || liveItem.sellerPhone) && (
                  <a
                    href={formatWhatsAppLink(
                      liveItem.sellerWhatsapp || liveItem.sellerPhone,
                      `Hi ${liveItem.sellerName}, I'm interested in "${liveItem.name}" on RE:SOURCE PSG iTech.`
                    )}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 min-w-[140px] px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/35 text-emerald-200 font-semibold flex items-center justify-center gap-1.5 font-mono-num"
                  >
                    <MessageCircle className="w-3.5 h-3.5" /> WA: {liveItem.sellerWhatsapp || liveItem.sellerPhone}
                  </a>
                )}
              </div>
            </div>

            <div className="text-xs text-slate-400 flex items-center justify-between pt-1">
              <span>
                PSG iTech · {liveItem.department} · {liveItem.academicYear} ({liveItem.semester})
              </span>
              <span className={`font-semibold ${isSold ? 'text-rose-400' : 'text-teal-300'}`}>
                {liveItem.status} · Qty {liveItem.quantity}
              </span>
            </div>
          </div>

          {/* Right Contiguous Details */}
          <div className="p-6 space-y-4 max-h-[84vh] overflow-y-auto">
            <div className="flex items-center justify-between text-xs text-purple-300">
              <span>{liveItem.category}</span>
              <div className="flex items-center gap-3">
                <Link
                  to="/3d-inspector"
                  onClick={onClose}
                  className="flex items-center gap-1 text-teal-300 hover:text-teal-200 font-semibold"
                >
                  <Box className="w-3.5 h-3.5" />
                  3D Kit Lab
                </Link>
                <button
                  type="button"
                  onClick={() => toggleWishlist(liveItem.id)}
                  className="flex items-center gap-1 text-pink-400 font-semibold"
                >
                  <Heart className={`w-4 h-4 ${isWishlisted ? 'fill-pink-500' : ''}`} />
                  {isWishlisted ? 'Saved' : 'Wishlist'}
                </button>
              </div>
            </div>

            <h2 className="text-xl sm:text-2xl font-extrabold text-white">{liveItem.name}</h2>
            <p className="text-sm text-slate-300 leading-relaxed">{liveItem.description}</p>

            {isSold && (
              <div className="p-3 rounded-2xl bg-rose-500/15 border border-rose-400/35 text-xs text-rose-200 flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-rose-300" />
                  This product has been marked as SOLD. Buyers can still rate and review below.
                </span>
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => updateResourceStatus(liveItem.id, 'Available')}
                    className="px-2.5 py-1 rounded-lg bg-white/15 text-white font-bold shrink-0"
                  >
                    Relist
                  </button>
                )}
              </div>
            )}

            {/* Price / Rent Summary */}
            <div className="p-4 rounded-2xl bg-[#0A081C] border border-purple-500/25 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-400">
                  {liveItem.action === 'Rent' ? 'Rental Rate' : `Campus Price (${liveItem.action})`}
                </p>
                <div className="flex items-baseline gap-2 font-mono-num mt-0.5">
                  <span className="text-2xl font-black text-white">
                    {liveItem.price === 0
                      ? '₹0 (Free)'
                      : liveItem.action === 'Rent'
                      ? `₹${liveItem.price.toLocaleString('en-IN')}/${liveItem.rentPeriodUnit || 'wk'}`
                      : `₹${liveItem.price.toLocaleString('en-IN')}`}
                  </span>
                  {liveItem.originalPrice > 0 && (
                    <span className="text-xs text-slate-500 line-through">
                      MRP ₹{liveItem.originalPrice.toLocaleString('en-IN')}
                    </span>
                  )}
                </div>
              </div>
              {savings > 0 && (
                <div className="text-right">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-teal-300 font-mono-num">
                    <TrendingDown className="w-3.5 h-3.5" /> Save ₹{savings.toLocaleString('en-IN')}
                  </span>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {liveItem.negotiable ? 'Affordable · Negotiable' : 'Affordable Campus Deal'}
                  </p>
                </div>
              )}
            </div>

            {/* Mutual Rent Deal & Return Damage Policy */}
            {!isSold && liveItem.action === 'Rent' && (
              <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-400/30 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-amber-200 flex items-center gap-1.5">
                    <CalendarClock className="w-4 h-4" /> Mutual Rental Deal (Buyer ↔ Owner)
                  </p>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-100 font-semibold">
                    Deal Mutually with {liveItem.sellerName}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {RENT_PERIODS.map((p) => (
                    <button
                      type="button"
                      key={p.weeks}
                      onClick={() => setSelectedWeeks(p.weeks)}
                      className={`py-2 px-2.5 rounded-xl border text-left transition ${
                        selectedWeeks === p.weeks
                          ? 'bg-amber-400 text-slate-950 font-bold border-amber-300'
                          : 'bg-[#0A081C] border-white/10 text-slate-200 hover:border-amber-400/50'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-amber-200 block mb-1">Agreed Return Date (Optional)</label>
                    <input
                      type="date"
                      value={rentReturnDate}
                      onChange={(e) => setRentReturnDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-xl bg-[#0A081C] border border-white/15 text-white text-xs font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-amber-200 block mb-1">Mutual Terms / Pickup Note</label>
                    <input
                      value={rentMutualNote}
                      onChange={(e) => setRentMutualNote(e.target.value)}
                      placeholder="e.g. Mutually agreed handover near Lab Block"
                      className="w-full px-2.5 py-1.5 rounded-xl bg-[#0A081C] border border-white/15 text-white text-xs"
                    />
                  </div>
                </div>
                <div className="flex justify-between items-center pt-1 font-mono-num text-amber-100">
                  <span>Total Rent ({rentPeriod.label}):</span>
                  <strong>
                    ₹{totalRentCost.toLocaleString('en-IN')} (+ ₹{liveItem.deposit || 0} refundable deposit)
                  </strong>
                </div>
                <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-400/35 text-[11px] text-rose-100 space-y-1.5">
                  <p className="font-bold text-rose-200 flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    Return Damage Fine Policy: ₹{damageFineAmount.toLocaleString('en-IN')}
                  </p>
                  <p className="text-slate-200">
                    {liveItem.damageFinePolicy ||
                      'Renting is dealt mutually between buyer and seller. If any damage occurs when returning the resource to the owner, the buyer and seller must contact each other directly and settle deals and fines mutually within themselves — without complaining to the website or website creators.'}
                  </p>
                  <label className="flex items-start gap-2 pt-0.5 cursor-pointer font-semibold text-white">
                    <input
                      type="checkbox"
                      checked={damageFineAgreed}
                      onChange={(e) => setDamageFineAgreed(e.target.checked)}
                      className="accent-rose-400 mt-0.5"
                    />
                    <span>
                      I agree to deal mutually with the owner, pay the damage fine (₹{damageFineAmount}) to the owner if damaged on return, and settle any damage or fine directly with the owner without complaining to the website or website creators.
                    </span>
                  </label>
                </div>
              </div>
            )}

            {liveItem.action === 'Borrow' && (
              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-400/25 text-xs text-cyan-100 space-y-1">
                <p>
                  <strong>Duration:</strong> {liveItem.borrowDuration || '14 Days'} · <strong>Deposit:</strong> ₹
                  {liveItem.deposit || 0} (Refundable)
                </p>
                {liveItem.borrowConditions && (
                  <p>
                    <strong>Conditions:</strong> {liveItem.borrowConditions}
                  </p>
                )}
              </div>
            )}

            {!isSold && liveItem.action === 'Exchange' && (
              <div className="space-y-2">
                <p className="text-xs text-pink-200">
                  <strong>Looking to swap for:</strong> {liveItem.exchangeFor || 'Open to cross-department offers'}
                </p>
                <input
                  value={counterOffer}
                  onChange={(e) => setCounterOffer(e.target.value)}
                  placeholder="Propose your item for swap (optional)..."
                  className="w-full px-3 py-2 rounded-xl bg-white/5 border border-pink-400/25 text-xs text-white"
                />
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-slate-300">
              <span className="flex items-center gap-1.5">
                Contributor: <strong className="text-white">{liveItem.sellerName}</strong>
                {liveItem.verified && <BadgeCheck className="w-4 h-4 text-teal-400" />}
                <span className="text-amber-300 font-semibold">· ★ {liveItem.sellerRating}</span>
              </span>
              <span>
                Condition: <strong>{liveItem.condition}</strong>
              </span>
            </div>

            {/* Online Payment Methods (GPay, PhonePe, Paytm, BHIM UPI, Cards, Net Banking, Cash) */}
            {needsPayment && (
              <div className="p-3.5 rounded-2xl bg-[#0A081C] border border-teal-400/30 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-teal-300 flex items-center gap-1.5">
                    <Wallet className="w-4 h-4" /> Choose Online Payment Method
                  </p>
                  <span className="text-[10px] text-slate-400">UPI · Cards · Net Banking</span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {PAYMENT_OPTIONS.map((opt) => {
                    const active = paymentMethod === opt.method;
                    return (
                      <button
                        type="button"
                        key={opt.method}
                        onClick={() => setPaymentMethod(opt.method)}
                        className={`p-2 rounded-xl border text-left transition ${
                          active
                            ? 'bg-teal-500/20 border-teal-400 text-white'
                            : 'bg-white/5 border-white/10 text-slate-300 hover:border-purple-400/40'
                        }`}
                      >
                        <p className="font-bold text-[11px] leading-tight">{opt.method}</p>
                        <p className="text-[10px] text-teal-300/90 mt-0.5">{opt.tag}</p>
                      </button>
                    );
                  })}
                </div>

                {selectedPaymentMeta.group === 'upi' && (
                  <div className="flex items-center gap-2 pt-1">
                    <Smartphone className="w-4 h-4 text-teal-300 shrink-0" />
                    <input
                      value={upiId}
                      onChange={(e) => setUpiId(e.target.value)}
                      placeholder={`Enter ${paymentMethod} UPI ID (e.g. yourname@okicici)`}
                      className="flex-1 px-3 py-2 rounded-xl bg-white/5 border border-teal-400/25 text-white text-xs"
                    />
                  </div>
                )}

                {selectedPaymentMeta.group === 'card' && (
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="col-span-2 flex items-center gap-2">
                      <CreditCard className="w-4 h-4 text-purple-300 shrink-0" />
                      <input
                        value={cardHolder}
                        onChange={(e) => setCardHolder(e.target.value)}
                        placeholder="Cardholder Name"
                        className="w-full px-3 py-2 rounded-xl bg-white/5 border border-purple-400/25 text-white text-xs"
                      />
                    </div>
                    <input
                      maxLength={4}
                      value={cardLast4}
                      onChange={(e) => setCardLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="Last 4 digits"
                      className="px-3 py-2 rounded-xl bg-white/5 border border-purple-400/25 text-white text-xs font-mono-num"
                    />
                  </div>
                )}

                {selectedPaymentMeta.group === 'bank' && (
                  <div className="flex items-center gap-2 pt-1">
                    <Landmark className="w-4 h-4 text-cyan-300 shrink-0" />
                    <select
                      value={selectedBank}
                      onChange={(e) => setSelectedBank(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-xl bg-[#13102E] border border-cyan-400/25 text-white text-xs"
                    >
                      {BANKS.map((b) => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Buyer Contact Inputs so Seller can Contact Buyer */}
            {!isSold && (
              <div className="p-3 rounded-2xl bg-[#0A081C] border border-purple-500/20 space-y-2 text-xs">
                <p className="font-semibold text-purple-200">
                  Your Contact Numbers (Shared with {liveItem.sellerName} to coordinate pickup)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="tel"
                    placeholder="Your Phone Number"
                    value={buyerPhone}
                    onChange={(e) => setBuyerPhone(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white font-mono-num"
                  />
                  <input
                    type="tel"
                    placeholder="Your WhatsApp Number"
                    value={buyerWhatsapp}
                    onChange={(e) => setBuyerWhatsapp(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-white/5 border border-teal-400/25 text-white font-mono-num"
                  />
                </div>
              </div>
            )}

            {/* Primary CTA + Negotiate Button */}
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                disabled={isSold}
                onClick={handlePrimaryAction}
                className="flex-1 py-3 px-4 rounded-xl gradient-btn font-bold text-sm text-white disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {isSold
                  ? 'Product Sold Out'
                  : liveItem.action === 'Sell'
                  ? `Pay ₹${liveItem.price.toLocaleString('en-IN')} via ${paymentMethod}`
                  : liveItem.action === 'Rent'
                  ? `Pay ₹${totalRentCost.toLocaleString('en-IN')} (${rentPeriod.weeks}w) · ${paymentMethod}`
                  : liveItem.action === 'Donate'
                  ? 'Request Free Donation'
                  : liveItem.action === 'Borrow'
                  ? `Request to Borrow (${liveItem.borrowDuration || '14 Days'})`
                  : 'Propose Exchange Swap'}
              </button>
              {!isSold && (liveItem.action === 'Sell' || liveItem.action === 'Rent') && (
                <button
                  type="button"
                  onClick={() => setNegOpen(!negOpen)}
                  className="py-3 px-4 rounded-xl bg-white/10 hover:bg-purple-500/30 border border-purple-400/35 text-xs font-bold text-purple-100 flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Handshake className="w-4 h-4 text-teal-300" /> Negotiate Price
                </button>
              )}
              {isOwner && !isSold && (
                <button
                  type="button"
                  onClick={() => updateResourceStatus(liveItem.id, 'Sold')}
                  className="py-3 px-3.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-400/35 text-xs font-bold text-rose-200 whitespace-nowrap"
                >
                  Mark Sold
                </button>
              )}
            </div>

            {/* Price Negotiation Panel */}
            {negOpen && !isSold && (
              <form
                onSubmit={handleNegotiateSubmit}
                className="p-3.5 rounded-2xl bg-[#0A081C] border border-teal-400/35 space-y-2.5 text-xs"
              >
                <p className="font-bold text-teal-300">
                  Make a Price Negotiation Offer to {liveItem.sellerName}
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-400 block mb-1">Your Offer (₹)</label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={negPrice}
                      onChange={(e) => setNegPrice(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-purple-400/30 text-white font-mono-num"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[11px] text-slate-400 block mb-1">Message to Seller</label>
                    <input
                      value={negNote}
                      onChange={(e) => setNegNote(e.target.value)}
                      placeholder="e.g. Can we settle near Library Block?"
                      className="w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-white"
                    />
                  </div>
                </div>
                <button type="submit" className="w-full py-2 rounded-xl bg-teal-500 text-slate-950 font-bold">
                  Send Negotiation Offer &amp; Share Contact
                </button>
              </form>
            )}

            {/* Direct Contact Seller Chat */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage(`${liveItem.sellerName} (${liveItem.department})`, msgText);
                setMsgText('');
              }}
              className="flex gap-2"
            >
              <input
                value={msgText}
                onChange={(e) => setMsgText(e.target.value)}
                placeholder={`In-app chat with ${liveItem.sellerName}...`}
                className="flex-1 px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-xs text-white"
              />
              <button
                type="submit"
                className="px-3.5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" /> Chat
              </button>
            </form>

            {/* Interactive Rating & Reviews */}
            <div className="pt-3 border-t border-white/10 space-y-2.5">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold text-purple-200">
                  Ratings &amp; Reviews ({liveItem.reviews?.length || 0})
                </p>
                <span className="text-xs font-bold text-amber-300 flex items-center gap-1 font-mono-num">
                  <Star className="w-3.5 h-3.5 fill-amber-300" /> {liveItem.sellerRating} / 5.0
                </span>
              </div>
              {liveItem.reviews?.map((rev) => (
                <div key={rev.id} className="p-2.5 rounded-xl bg-white/5 text-xs">
                  <div className="flex justify-between text-slate-300">
                    <strong>
                      {rev.author} ({rev.department})
                    </strong>
                    <span className="text-amber-300 flex items-center gap-0.5 font-mono-num">
                      <Star className="w-3 h-3 fill-amber-300" /> {rev.rating}/5
                    </span>
                  </div>
                  <p className="text-slate-400 mt-1">{rev.text}</p>
                </div>
              ))}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  addReview(liveItem.id, reviewRating, reviewText);
                  setReviewText('');
                }}
                className="space-y-2 bg-white/5 p-3 rounded-2xl"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-300 font-semibold">Rate this product &amp; seller:</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        type="button"
                        key={n}
                        onClick={() => setReviewRating(n)}
                        className="p-0.5 transition hover:scale-110"
                        aria-label={`Rate ${n} stars`}
                      >
                        <Star
                          className={`w-4 h-4 ${
                            n <= reviewRating ? 'fill-amber-300 text-amber-300' : 'text-slate-500'
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    required
                    value={reviewText}
                    onChange={(e) => setReviewText(e.target.value)}
                    placeholder="Share your experience with the product & handover..."
                    className="flex-1 px-3 py-1.5 rounded-lg bg-[#0A081C] border border-white/10 text-xs text-white"
                  />
                  <button
                    type="submit"
                    className="px-3.5 py-1.5 rounded-lg gradient-btn text-xs font-bold text-white"
                  >
                    Submit Review
                  </button>
                </div>
              </form>
            </div>

            <button
              type="button"
              onClick={() => addReport(liveItem.name, 'User flagged listing for review')}
              className="text-xs text-slate-500 hover:text-rose-400 flex items-center gap-1"
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Report listing
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
