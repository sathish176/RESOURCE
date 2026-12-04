import React, { useState, useEffect, useRef } from 'react';
import QRCode from 'qrcode';
import {
  X,
  ShieldCheck,
  Smartphone,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Clock,
  RefreshCw,
  Handshake,
  RotateCcw,
  QrCode,
  Download,
  Copy,
  Upload,
  BellRing,
  XCircle,
} from 'lucide-react';
import { useApp, type CreatePaymentOrderResult } from '../context/AppContext';
import type { PaymentCheckoutRequest, PaymentMethod, PaymentOrder } from '../types';

export type { PaymentCheckoutRequest };

function compressProofImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 900;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => resolve(String(reader.result));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Failed to read image'));
    reader.readAsDataURL(file);
  });
}

const UPI_APPS: Array<{
  method: PaymentMethod;
  shortName: string;
}> = [
  { method: 'Google Pay (GPay)', shortName: 'Google Pay' },
  { method: 'PhonePe', shortName: 'PhonePe' },
  { method: 'Paytm', shortName: 'Paytm' },
  { method: 'BHIM / Other UPI', shortName: 'Any UPI App' },
];

function isUpiMethod(method: PaymentMethod): boolean {
  return (
    method === 'Google Pay (GPay)' ||
    method === 'PhonePe' ||
    method === 'Paytm' ||
    method === 'BHIM / Other UPI'
  );
}

export default function PaymentCheckoutModal({
  request,
  onClose,
  onSuccess,
}: {
  request: PaymentCheckoutRequest | null;
  onClose: () => void;
  onSuccess?: (txId?: string) => void;
}) {
  const {
    user,
    resources,
    createPaymentOrder,
    submitQrPaymentProof,
    requestSellerQrUpload,
    cancelPaymentOrder,
    pollPaymentOrderStatus,
    showToast,
  } = useApp();

  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(
    request?.paymentMethod || 'Google Pay (GPay)'
  );
  const [phoneInput, setPhoneInput] = useState('');
  const [whatsappInput, setWhatsappInput] = useState('');
  const [phase, setPhase] = useState<
    | 'ready'
    | 'initiating'
    | 'qr_scan'
    | 'submitting_proof'
    | 'verification_pending'
    | 'qr_missing'
    | 'paid'
    | 'failed'
    | 'cancelled'
    | 'timed_out'
  >('ready');
  const [activeOrder, setActiveOrder] = useState<PaymentOrder | null>(null);
  const [sellerQrInfo, setSellerQrInfo] = useState<CreatePaymentOrderResult['sellerQr'] | null>(null);
  const [generatedQrDataUrl, setGeneratedQrDataUrl] = useState<string>('');
  const [qrViewMode, setQrViewMode] = useState<'dynamic' | 'uploaded'>('dynamic');
  const [upiRefInput, setUpiRefInput] = useState('');
  const [proofImage, setProofImage] = useState<string>('');
  const [notifiedSellerQr, setNotifiedSellerQr] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  const autoInitiatedKeyRef = useRef<string>('');

  const matchedResource = request ? resources.find((r) => r.id === request.resourceId) : undefined;
  const sellerName = request?.sellerName || matchedResource?.sellerName || 'Campus Seller';
  const sellerDept = request?.sellerDepartment || matchedResource?.department;
  const preknownSellerQr = request?.sellerPaymentQr || matchedResource?.sellerPaymentQr;
  const preknownSellerUpi = request?.sellerUpiId || matchedResource?.sellerUpiId;

  const effectiveInitialPhone = (request?.buyerPhone ?? user?.phone ?? '').trim();
  const effectiveInitialWa = (request?.buyerWhatsapp ?? user?.whatsapp ?? effectiveInitialPhone).trim();
  const needsContactInput = Boolean(
    request && request.actionType !== 'Fine' && (!effectiveInitialPhone || !effectiveInitialWa)
  );

  const runInitiateOrder = async (
    methodOverride?: PaymentMethod,
    phoneOverride?: string,
    waOverride?: string
  ) => {
    if (!request) return;
    const methodToUse = methodOverride || selectedMethod;
    const cleanPhone = (phoneOverride ?? phoneInput).trim();
    const cleanWa = ((waOverride ?? whatsappInput) || cleanPhone).trim();
    if (request.actionType !== 'Fine' && (!cleanPhone || !cleanWa)) {
      showToast('Enter your Phone & WhatsApp number so the seller can coordinate pickup.', 'error');
      return;
    }

    setPhase('initiating');
    setErrorMsg('');

    const res = await createPaymentOrder({
      actionType: request.actionType,
      resourceId: request.resourceId,
      paymentMethod: methodToUse,
      negotiationId: request.negotiationId,
      fineTxId: request.fineTxId,
      rentWeeks: request.rentWeeks,
      rentReturnDate: request.rentReturnDate,
      rentMutualNote: request.rentMutualNote,
      buyerPhone: cleanPhone || undefined,
      buyerWhatsapp: cleanWa || undefined,
    });

    if (!res.ok) {
      if (res.missingSellerQr) {
        setPhase('qr_missing');
        setErrorMsg(
          res.error ||
            `${sellerName} hasn't added their UPI ID or Payment QR Code yet. Notify ${sellerName} or use Campus Handover.`
        );
      } else {
        setPhase('failed');
        setErrorMsg(res.error || 'Unable to start payment.');
      }
      return;
    }

    if (res.order) {
      setActiveOrder(res.order);
      if (res.order.status === 'Campus Handover' || res.order.status === 'Paid') {
        setPhase('paid');
        onSuccess?.(res.order.transactionId);
        return;
      }
      if (res.order.status === 'Verification Pending') {
        setUpiRefInput(res.order.upiTransactionRef || '');
        setPhase('verification_pending');
        return;
      }
      if (res.order.status === 'Failed') {
        setPhase('failed');
        setErrorMsg(res.order.failureReason || 'Payment verification failed. Please retry.');
        return;
      }
      if (res.order.gateway === 'seller_qr' || res.sellerQr) {
        const info = res.sellerQr || {
          qrImage: res.order.sellerQrImage,
          upiVpa: res.order.sellerUpiId,
          sellerName,
          amountInr: res.order.amountInr,
        };
        setSellerQrInfo(info);
        setQrViewMode(info.upiVpa ? 'dynamic' : 'uploaded');
        setPhase('qr_scan');
        return;
      }
    }

    setPhase('failed');
    setErrorMsg('Payment order response was incomplete.');
  };

  useEffect(() => {
    if (!request) {
      autoInitiatedKeyRef.current = '';
      return;
    }

    const initialMethod =
      request.paymentMethod && (isUpiMethod(request.paymentMethod) || request.paymentMethod === 'Cash on Campus Handover' || request.paymentMethod === 'Mutual Deal (Settle with Owner)')
        ? request.paymentMethod
        : 'Google Pay (GPay)';

    setSelectedMethod(initialMethod);
    setPhoneInput((request.buyerPhone ?? user?.phone ?? '').trim());
    setWhatsappInput((request.buyerWhatsapp ?? user?.whatsapp ?? user?.phone ?? '').trim());
    setPhase('ready');
    setActiveOrder(null);
    setSellerQrInfo(null);
    setGeneratedQrDataUrl('');
    setUpiRefInput('');
    setProofImage('');
    setNotifiedSellerQr(false);
    setErrorMsg('');
    setSecondsLeft(0);

    const requestKey = `${request.actionType}|${request.resourceId}|${request.amountInr}|${request.negotiationId || ''}|${request.fineTxId || ''}`;
    if (
      autoInitiatedKeyRef.current !== requestKey &&
      !needsContactInput &&
      isUpiMethod(initialMethod)
    ) {
      autoInitiatedKeyRef.current = requestKey;
      void runInitiateOrder(initialMethod, effectiveInitialPhone, effectiveInitialWa);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // Generate dynamic exact-amount UPI QR code whenever seller has a verified UPI ID
  useEffect(() => {
    let active = true;
    const upiId = sellerQrInfo?.upiVpa || activeOrder?.sellerUpiId;
    const amountVal = activeOrder?.amountInr || request?.amountInr || 0;
    if ((phase === 'qr_scan' || phase === 'submitting_proof') && upiId && request && amountVal > 0) {
      const upiUri =
        sellerQrInfo?.upiUri ||
        `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(
          sellerName
        )}&am=${encodeURIComponent(amountVal.toFixed(2))}&cu=INR&tr=${encodeURIComponent(
          activeOrder?.id || 'ORDER'
        )}&tn=${encodeURIComponent(`RE:SOURCE ${request.resourceName.slice(0, 32)}`)}`;
      QRCode.toDataURL(upiUri, { width: 280, margin: 2 })
        .then((url) => {
          if (active) setGeneratedQrDataUrl(url);
        })
        .catch(() => {
          if (active) setGeneratedQrDataUrl('');
        });
    }
    return () => {
      active = false;
    };
  }, [phase, sellerQrInfo, activeOrder, sellerName, request]);

  useEffect(() => {
    if (!activeOrder || phase !== 'qr_scan') return;
    const updateTimer = () => {
      const rem = Math.max(0, Math.floor((activeOrder.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0) {
        setPhase('timed_out');
        setErrorMsg('QR checkout session timed out. Click Try Again to generate a fresh order.');
      }
    };
    updateTimer();
    const id = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(id);
  }, [activeOrder, phase]);

  if (!request) return null;

  const isOfflineMethod =
    selectedMethod === 'Cash on Campus Handover' || selectedMethod === 'Mutual Deal (Settle with Owner)';
  const showNegotiatedBadge =
    Boolean(request.negotiationId) &&
    typeof request.listedPriceInr === 'number' &&
    request.listedPriceInr !== request.amountInr;

  const handleSubmitQrProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    const cleanRef = upiRefInput.trim().replace(/\s+/g, '');
    if (cleanRef.length < 6) {
      setErrorMsg('Enter your UPI Transaction ID / UTR / RRN number (at least 6 characters from your UPI app).');
      return;
    }
    setPhase('submitting_proof');
    setErrorMsg('');
    const res = await submitQrPaymentProof({
      orderId: activeOrder.id,
      upiTransactionRef: cleanRef,
      paymentProofImage: proofImage || undefined,
      paymentMethod: isUpiMethod(selectedMethod) ? selectedMethod : 'BHIM / Other UPI',
    });
    if (!res.ok) {
      setPhase('qr_scan');
      setErrorMsg(res.error || 'Could not submit payment reference.');
      return;
    }
    if (res.order) setActiveOrder(res.order);
    setPhase('verification_pending');
  };

  const handleProofUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressProofImage(file);
      setProofImage(compressed);
      showToast('Payment screenshot attached!');
    } catch {
      showToast('Could not read payment screenshot.', 'error');
    }
    e.target.value = '';
  };

  const handleCheckStatus = async () => {
    if (!activeOrder) return;
    const statusRes = await pollPaymentOrderStatus(activeOrder.id);
    if (statusRes.order) {
      setActiveOrder(statusRes.order);
      if (statusRes.order.status === 'Paid') {
        setPhase('paid');
        showToast('Payment verified & Paid!');
        onSuccess?.(statusRes.order.transactionId);
      } else if (statusRes.order.status === 'Timed Out') {
        setPhase('timed_out');
        setErrorMsg('Order timed out.');
      } else if (statusRes.order.status === 'Failed') {
        setPhase('failed');
        setErrorMsg(statusRes.order.failureReason || 'Payment verification failed.');
      } else if (statusRes.order.status === 'Cancelled') {
        setPhase('cancelled');
        setErrorMsg('Order was cancelled.');
      } else {
        showToast(`Current payment status: ${statusRes.order.status}`);
      }
    }
  };

  const handleCancelOrder = async () => {
    if (activeOrder && activeOrder.status !== 'Paid' && activeOrder.status !== 'Cancelled') {
      await cancelPaymentOrder(activeOrder.id);
    }
    setPhase('cancelled');
    onClose();
  };

  const handleCloseModal = () => {
    if (activeOrder && (activeOrder.status === 'Pending' || activeOrder.status === 'Created')) {
      void cancelPaymentOrder(activeOrder.id);
    }
    onClose();
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const campusOfflineLabel: PaymentMethod =
    request.actionType === 'Rent' || request.actionType === 'Fine'
      ? 'Mutual Deal (Settle with Owner)'
      : 'Cash on Campus Handover';

  const uploadedQrSrc = sellerQrInfo?.qrImage || activeOrder?.sellerQrImage || preknownSellerQr;
  const displayedUpiId = sellerQrInfo?.upiVpa || activeOrder?.sellerUpiId || preknownSellerUpi;
  const displayedQrSrc =
    qrViewMode === 'dynamic' && generatedQrDataUrl
      ? generatedQrDataUrl
      : uploadedQrSrc || generatedQrDataUrl;
  const payableAmount = activeOrder?.amountInr || request.amountInr;

  return (
    <div className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="w-full sm:max-w-lg glass-card-strong rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 border border-teal-400/35 shadow-2xl space-y-4 relative max-h-[94vh] overflow-y-auto">
        <button
          type="button"
          onClick={handleCloseModal}
          className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-rose-500/30 text-slate-200"
          aria-label="Close checkout"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Simple Product + Seller + Final Price Summary */}
        <div className="space-y-2 pr-8">
          <p className="text-[11px] font-bold uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" /> Direct UPI QR Checkout · {request.actionType}
          </p>
          <h2 className="text-lg sm:text-xl font-black text-white leading-snug">{request.resourceName}</h2>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 pb-2 border-b border-white/10">
            <div className="text-xs text-slate-300">
              <span>Seller: </span>
              <strong className="text-white">{sellerName}</strong>
              {sellerDept ? <span className="text-purple-300"> ({sellerDept})</span> : null}
              {showNegotiatedBadge && (
                <div className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-teal-500/20 border border-teal-400/35 text-[10px] font-bold text-teal-200">
                  <Handshake className="w-3 h-3" /> Agreed Negotiated Price
                </div>
              )}
            </div>
            <div className="text-right font-mono-num">
              {showNegotiatedBadge && (
                <span className="text-xs text-slate-500 line-through mr-2">
                  ₹{request.listedPriceInr!.toLocaleString('en-IN')}
                </span>
              )}
              <span className="text-2xl sm:text-3xl font-black text-teal-300">
                ₹{payableAmount.toLocaleString('en-IN')}
              </span>
            </div>
          </div>

          <div className="px-3 py-2 rounded-xl border bg-teal-500/10 border-teal-400/35 text-[11px] text-teal-100 flex items-start gap-2">
            <QrCode className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
            <span>
              Pay <strong>₹{payableAmount.toLocaleString('en-IN')}</strong> directly to{' '}
              <strong>{sellerName}</strong> via any UPI app (GPay, PhonePe, Paytm, BHIM), then submit your UTR/RRN for seller or admin verification.
            </span>
          </div>
        </div>

        {/* Contact Info — shown only if Phone/WhatsApp not yet on profile */}
        {needsContactInput &&
          phase !== 'paid' &&
          phase !== 'verification_pending' &&
          phase !== 'qr_scan' &&
          phase !== 'submitting_proof' && (
            <div className="p-3 rounded-2xl bg-[#0A081C] border border-purple-400/25 space-y-2 text-xs">
              <p className="font-semibold text-purple-200">
                Contact Info (for {sellerName} to coordinate campus handover)
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="Phone Number"
                  className="px-3 py-2.5 rounded-xl bg-white/5 border border-white/15 text-white font-mono-num"
                />
                <input
                  type="tel"
                  value={whatsappInput}
                  onChange={(e) => setWhatsappInput(e.target.value)}
                  placeholder="WhatsApp Number"
                  className="px-3 py-2.5 rounded-xl bg-white/5 border border-teal-400/25 text-white font-mono-num"
                />
              </div>
            </div>
          )}

        {/* Loading State when auto-generating QR order */}
        {phase === 'initiating' && (
          <div className="p-6 rounded-2xl bg-[#0A081C] border border-teal-400/30 text-center space-y-2">
            <Loader2 className="w-7 h-7 animate-spin text-teal-300 mx-auto" />
            <p className="text-xs font-bold text-slate-200">Loading {sellerName}&apos;s UPI QR Code...</p>
          </div>
        )}

        {/* Payment Method Selection (only when in ready / failed / timed_out) */}
        {(phase === 'ready' || phase === 'failed' || phase === 'timed_out') && (
          <div className="space-y-2.5">
            <p className="text-xs font-bold text-purple-200 flex items-center gap-1.5">
              <Smartphone className="w-3.5 h-3.5 text-teal-300" /> Choose Payment Option
            </p>
            <div className="grid grid-cols-2 gap-2">
              {UPI_APPS.map((app) => {
                const active = selectedMethod === app.method;
                return (
                  <button
                    type="button"
                    key={app.method}
                    onClick={() => {
                      setSelectedMethod(app.method);
                      setPhase('ready');
                      setErrorMsg('');
                    }}
                    className={`p-3 rounded-2xl border text-left transition min-h-[54px] flex flex-col justify-center ${
                      active
                        ? 'bg-teal-500/20 border-teal-400 text-white'
                        : 'bg-[#0A081C] border-white/10 text-slate-200 hover:border-teal-400/40'
                    }`}
                  >
                    <span className="text-xs sm:text-sm font-extrabold leading-tight">{app.shortName}</span>
                    <span className="text-[10px] text-slate-400">UPI QR Code</span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedMethod(campusOfflineLabel);
                setPhase('ready');
                setErrorMsg('');
              }}
              className={`w-full p-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                isOfflineMethod
                  ? 'bg-amber-500/20 border-amber-400 text-amber-100'
                  : 'bg-[#0A081C] border-white/10 text-slate-300 hover:border-white/25'
              }`}
            >
              <Handshake className="w-4 h-4 text-amber-300" /> {campusOfflineLabel}
            </button>
          </div>
        )}

        {/* SELLER QR SCAN & PAY STAGE */}
        {(phase === 'qr_scan' || phase === 'submitting_proof') && activeOrder && (
          <div className="p-4 rounded-2xl bg-[#0A081C] border border-teal-400/40 space-y-3.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-teal-300 flex items-center gap-1.5">
                <QrCode className="w-4 h-4" /> Scan &amp; Pay ₹{payableAmount.toLocaleString('en-IN')}
              </span>
              <span className="font-mono-num text-amber-300 font-bold flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> {mins}:{secs}
              </span>
            </div>

            {displayedUpiId && uploadedQrSrc && (
              <div className="flex gap-1.5 p-1 rounded-xl bg-white/5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setQrViewMode('dynamic')}
                  className={`flex-1 py-1.5 rounded-lg font-bold transition ${
                    qrViewMode === 'dynamic' ? 'bg-teal-500 text-slate-950' : 'text-slate-300'
                  }`}
                >
                  Exact-Amount QR (₹{payableAmount})
                </button>
                <button
                  type="button"
                  onClick={() => setQrViewMode('uploaded')}
                  className={`flex-1 py-1.5 rounded-lg font-bold transition ${
                    qrViewMode === 'uploaded' ? 'bg-teal-500 text-slate-950' : 'text-slate-300'
                  }`}
                >
                  Seller&apos;s Uploaded QR
                </button>
              </div>
            )}

            <div className="flex flex-col items-center gap-2.5 p-3.5 rounded-2xl bg-white text-slate-900">
              {displayedQrSrc ? (
                <img
                  src={displayedQrSrc}
                  alt={`${sellerName} UPI Payment QR Code`}
                  className="w-52 h-52 sm:w-56 sm:h-56 object-contain rounded-xl border border-slate-200"
                />
              ) : (
                <div className="w-52 h-52 flex flex-col items-center justify-center text-slate-500 gap-2">
                  <Loader2 className="w-6 h-6 animate-spin" />
                  <span>Generating QR Code...</span>
                </div>
              )}
              <div className="text-center space-y-0.5">
                <p className="text-xs font-bold text-slate-600">Pay Exact Amount to {sellerName}</p>
                <p className="text-2xl font-black text-slate-950 font-mono-num">
                  ₹{payableAmount.toLocaleString('en-IN')}
                </p>
                {displayedUpiId && (
                  <p className="text-[11px] font-mono-num text-slate-800 font-bold">{displayedUpiId}</p>
                )}
                <p className="text-[10px] font-mono-num text-slate-500">Order Ref: {activeOrder.id}</p>
              </div>
            </div>

            {/* Same-phone friendly controls: Copy UPI ID + Copy Amount + Save QR */}
            <div className="flex flex-wrap gap-2">
              {displayedUpiId && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(displayedUpiId);
                    showToast(`Copied Seller UPI ID: ${displayedUpiId}`);
                  }}
                  className="flex-1 min-w-[140px] py-2.5 px-3 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/40 text-teal-100 font-bold flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" /> Copy Seller UPI ID
                </button>
              )}
              {displayedQrSrc && (
                <a
                  href={displayedQrSrc}
                  download={`RE-SOURCE-${sellerName.replace(/\s+/g, '-')}-QR.png`}
                  className="flex-1 min-w-[140px] py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-teal-300" /> Save QR Image
                </a>
              )}
            </div>

            {/* Submit UTR / RRN Reference & Optional Screenshot */}
            <form onSubmit={handleSubmitQrProof} className="space-y-2.5 pt-2 border-t border-white/10">
              <div>
                <p className="text-[11px] text-slate-300 mb-1.5 font-semibold">Paid using UPI App:</p>
                <div className="grid grid-cols-4 gap-1.5">
                  {UPI_APPS.map((app) => (
                    <button
                      type="button"
                      key={app.method}
                      onClick={() => setSelectedMethod(app.method)}
                      className={`py-1.5 px-1 rounded-lg border text-[10px] font-bold transition ${
                        selectedMethod === app.method
                          ? 'bg-teal-500/25 border-teal-400 text-teal-100'
                          : 'bg-white/5 border-white/10 text-slate-300'
                      }`}
                    >
                      {app.shortName}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-teal-200 block mb-1">
                  Enter UPI Transaction ID / UTR / RRN after paying ₹{payableAmount}:
                </label>
                <input
                  required
                  value={upiRefInput}
                  onChange={(e) => {
                    setUpiRefInput(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="e.g. 429812345678 (12-digit UTR / RRN)"
                  className="w-full px-3 py-2.5 rounded-xl bg-white/5 border border-teal-400/35 text-white font-mono-num"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="cursor-pointer px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-dashed border-white/25 text-slate-200 font-semibold inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5 text-teal-300" />
                  {proofImage ? 'Change Payment Screenshot' : 'Attach Payment Screenshot (Optional)'}
                  <input type="file" accept="image/*" onChange={handleProofUpload} className="hidden" />
                </label>
                {proofImage && (
                  <div className="flex items-center gap-1.5">
                    <img src={proofImage} alt="Payment proof" className="w-9 h-9 rounded-lg object-cover border border-teal-400/40" />
                    <button
                      type="button"
                      onClick={() => setProofImage('')}
                      className="text-[11px] text-rose-300 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>

              {errorMsg && (
                <p className="text-rose-300 text-[11px] flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" /> {errorMsg}
                </p>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={phase === 'submitting_proof'}
                  className="flex-1 min-w-[180px] py-3 px-4 rounded-xl gradient-btn text-white font-extrabold flex items-center justify-center gap-2 disabled:opacity-60 min-h-[46px]"
                >
                  {phase === 'submitting_proof' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Submitting UTR...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" /> Submit UTR for Verification
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMethod(campusOfflineLabel);
                    void runInitiateOrder(campusOfflineLabel);
                  }}
                  className="px-3 py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/30 text-amber-200 font-semibold"
                >
                  Pay Cash Instead
                </button>
                <button
                  type="button"
                  onClick={handleCancelOrder}
                  className="px-3 py-2.5 rounded-xl bg-white/10 hover:bg-rose-500/20 text-slate-200 font-semibold inline-flex items-center gap-1"
                >
                  <XCircle className="w-3.5 h-3.5" /> Cancel
                </button>
              </div>
            </form>
          </div>
        )}

        {/* SELLER UPI/QR NOT CONFIGURED YET */}
        {phase === 'qr_missing' && (
          <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs space-y-2.5">
            <p className="font-bold text-amber-200 flex items-center gap-1.5">
              <QrCode className="w-4 h-4 shrink-0" /> Seller UPI / QR Code Not Added Yet
            </p>
            <p className="text-slate-200 leading-relaxed">{errorMsg}</p>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                disabled={notifiedSellerQr}
                onClick={async () => {
                  const sent = await requestSellerQrUpload(request.resourceId);
                  if (sent) setNotifiedSellerQr(true);
                }}
                className="flex-1 py-2.5 px-3 rounded-xl bg-teal-500/25 hover:bg-teal-500/35 border border-teal-400/40 text-teal-100 font-bold flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <BellRing className="w-3.5 h-3.5" />
                {notifiedSellerQr ? `Notified ${sellerName}` : `Notify ${sellerName} to Add UPI QR`}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedMethod(campusOfflineLabel);
                  setPhase('ready');
                  setErrorMsg('');
                }}
                className="flex-1 py-2.5 px-3 rounded-xl bg-amber-400 text-slate-950 font-bold"
              >
                Use {campusOfflineLabel}
              </button>
            </div>
          </div>
        )}

        {errorMsg && phase !== 'qr_missing' && phase !== 'qr_scan' && (
          <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-400/40 text-xs text-rose-200 space-y-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
            {(phase === 'failed' || phase === 'timed_out') && (
              <button
                type="button"
                onClick={() => {
                  setPhase('ready');
                  setErrorMsg('');
                }}
                className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white font-bold inline-flex items-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Retry Payment
              </button>
            )}
          </div>
        )}

        {/* VERIFICATION PENDING (NEVER AUTO-PAID) */}
        {phase === 'verification_pending' && (
          <div className="p-5 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-center space-y-2.5">
            <Clock className="w-11 h-11 text-amber-300 mx-auto" />
            <p className="text-lg font-black text-white">Payment Verification Pending</p>
            <p className="text-xs text-slate-200 leading-relaxed">
              Your UTR reference has been sent to <strong className="text-white">{sellerName}</strong> and Admin. The order will be marked <strong>Paid</strong> once verified.
            </p>
            <div className="p-2.5 rounded-xl bg-[#0A081C] border border-white/10 text-[11px] text-slate-300 space-y-1 font-mono-num">
              <div>Order: {activeOrder?.id}</div>
              <div>Amount: ₹{payableAmount.toLocaleString('en-IN')}</div>
              {(activeOrder?.upiTransactionRef || upiRefInput) && (
                <div className="text-teal-300">UTR / RRN: {activeOrder?.upiTransactionRef || upiRefInput}</div>
              )}
              <div className="text-amber-300 font-bold">Status: Verification Pending</div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCheckStatus}
                className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-slate-200 flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh Status
              </button>
              <button
                type="button"
                onClick={handleCancelOrder}
                className="px-3.5 py-2.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 text-xs font-bold text-rose-200 flex items-center gap-1"
              >
                <XCircle className="w-3.5 h-3.5" /> Cancel Order
              </button>
              <button
                type="button"
                onClick={() => {
                  onSuccess?.(activeOrder?.transactionId);
                  onClose();
                }}
                className="flex-1 py-2.5 rounded-xl gradient-btn text-sm font-bold text-white"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {/* CONFIRMED PAID / CAMPUS HANDOVER */}
        {phase === 'paid' && (
          <div className="p-5 rounded-2xl bg-teal-500/15 border border-teal-400/40 text-center space-y-2.5">
            <CheckCircle2 className="w-11 h-11 text-teal-300 mx-auto" />
            <p className="text-lg font-black text-white">
              {isOfflineMethod ? 'Campus Order Confirmed!' : 'Payment Verified & Paid!'}
            </p>
            <p className="text-xs text-slate-200">
              Seller <strong className="text-white">{sellerName}</strong> has been notified.
            </p>
            <div className="p-2.5 rounded-xl bg-[#0A081C] border border-white/10 text-[11px] text-slate-300 space-y-1 font-mono-num">
              <div>Order: {activeOrder?.id}</div>
              {(activeOrder?.gatewayPaymentId || activeOrder?.upiTransactionRef) && (
                <div>UTR / Ref: {activeOrder.gatewayPaymentId || activeOrder.upiTransactionRef}</div>
              )}
              {activeOrder?.settlementStatus && (
                <div className="text-teal-300">Status: {activeOrder.status} ({activeOrder.settlementStatus})</div>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-3 rounded-xl gradient-btn text-sm font-bold text-white"
            >
              Done
            </button>
          </div>
        )}

        {/* Primary CTA when in ready / failed / timed_out */}
        {(phase === 'ready' || phase === 'failed' || phase === 'timed_out') && (
          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void runInitiateOrder()}
              className="flex-1 py-3.5 px-4 rounded-2xl gradient-btn text-sm sm:text-base font-extrabold text-white flex items-center justify-center gap-2 min-h-[48px]"
            >
              {isOfflineMethod ? (
                <>Confirm Handover · ₹{request.amountInr.toLocaleString('en-IN')}</>
              ) : (
                <>
                  <QrCode className="w-4 h-4" /> Show UPI QR Code · ₹{request.amountInr.toLocaleString('en-IN')}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleCloseModal}
              className="px-4 py-3.5 rounded-2xl bg-white/10 hover:bg-white/15 text-xs font-bold text-slate-200"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
