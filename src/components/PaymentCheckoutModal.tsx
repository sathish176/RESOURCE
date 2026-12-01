import React, { useState, useEffect, useCallback } from 'react';
import QRCode from 'qrcode';
import {
  X,
  ShieldCheck,
  Wallet,
  Smartphone,
  CreditCard,
  Landmark,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Clock,
  RefreshCw,
  Handshake,
  BadgeCheck,
  Info,
  RotateCcw,
  QrCode,
  Download,
  Copy,
  Upload,
  ExternalLink,
  BellRing,
} from 'lucide-react';
import { useApp, type CreatePaymentOrderResult } from '../context/AppContext';
import type { PaymentCheckoutRequest, PaymentMethod, PaymentOrder } from '../types';

export type { PaymentCheckoutRequest };

interface RazorpayWindow extends Window {
  Razorpay?: new (options: Record<string, unknown>) => {
    open: () => void;
    on: (event: string, handler: (resp: { error?: { description?: string; reason?: string } }) => void) => void;
  };
}

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    const win = window as RazorpayWindow;
    if (win.Razorpay) {
      resolve(true);
      return;
    }
    const existing = document.querySelector('script[src="https://checkout.razorpay.com/v1/checkout.js"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean((window as RazorpayWindow).Razorpay)));
      existing.addEventListener('error', () => resolve(false));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(Boolean((window as RazorpayWindow).Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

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
  subtitle: string;
  accent: string;
}> = [
  {
    method: 'Google Pay (GPay)',
    shortName: 'Google Pay',
    subtitle: 'Scan Seller QR / UPI',
    accent: 'border-teal-400/50 text-teal-200',
  },
  {
    method: 'PhonePe',
    shortName: 'PhonePe',
    subtitle: 'Scan Seller QR / UPI',
    accent: 'border-purple-400/50 text-purple-200',
  },
  {
    method: 'Paytm',
    shortName: 'Paytm',
    subtitle: 'Scan Seller QR / UPI',
    accent: 'border-cyan-400/50 text-cyan-200',
  },
  {
    method: 'BHIM / Other UPI',
    shortName: 'Any UPI / QR',
    subtitle: 'BHIM, Amazon, Bank UPI',
    accent: 'border-indigo-400/50 text-indigo-200',
  },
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
    verifyRazorpayPayment,
    submitQrPaymentProof,
    requestSellerQrUpload,
    cancelPaymentOrder,
    failPaymentOrder,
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
    | 'pending_verification'
    | 'qr_missing'
    | 'pending'
    | 'verifying'
    | 'paid'
    | 'failed'
    | 'cancelled'
    | 'timed_out'
    | 'config_needed'
  >('ready');
  const [activeOrder, setActiveOrder] = useState<PaymentOrder | null>(null);
  const [sellerQrInfo, setSellerQrInfo] = useState<CreatePaymentOrderResult['sellerQr'] | null>(null);
  const [generatedQrDataUrl, setGeneratedQrDataUrl] = useState<string>('');
  const [upiRefInput, setUpiRefInput] = useState('');
  const [proofImage, setProofImage] = useState<string>('');
  const [notifiedSellerQr, setNotifiedSellerQr] = useState(false);
  const [rzpPayload, setRzpPayload] = useState<CreatePaymentOrderResult['razorpay'] | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [missingVars, setMissingVars] = useState<string[]>([]);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  const matchedResource = request ? resources.find((r) => r.id === request.resourceId) : undefined;
  const sellerName = request?.sellerName || matchedResource?.sellerName || 'Campus Seller';
  const sellerDept = request?.sellerDepartment || matchedResource?.department;
  const sellerRouteVerified = request?.sellerRouteVerified ?? Boolean(matchedResource?.sellerRouteVerified);
  const preknownSellerQr = request?.sellerPaymentQr || matchedResource?.sellerPaymentQr;
  const preknownSellerUpi = request?.sellerUpiId || matchedResource?.sellerUpiId;
  const sellerHasQr = Boolean(preknownSellerQr || preknownSellerUpi);

  const effectiveInitialPhone = (request?.buyerPhone ?? user?.phone ?? '').trim();
  const effectiveInitialWa = (request?.buyerWhatsapp ?? user?.whatsapp ?? effectiveInitialPhone).trim();
  const needsContactInput = Boolean(request && request.actionType !== 'Fine' && (!effectiveInitialPhone || !effectiveInitialWa));

  useEffect(() => {
    if (request) {
      setSelectedMethod(request.paymentMethod || 'Google Pay (GPay)');
      setPhoneInput((request.buyerPhone ?? user?.phone ?? '').trim());
      setWhatsappInput((request.buyerWhatsapp ?? user?.whatsapp ?? user?.phone ?? '').trim());
      setPhase('ready');
      setActiveOrder(null);
      setSellerQrInfo(null);
      setGeneratedQrDataUrl('');
      setUpiRefInput('');
      setProofImage('');
      setNotifiedSellerQr(false);
      setRzpPayload(null);
      setErrorMsg('');
      setMissingVars([]);
      setSecondsLeft(0);
    }
  }, [request, user?.phone, user?.whatsapp]);

  // Generate fallback scannable QR image only if seller saved UPI ID without uploading a QR image
  useEffect(() => {
    let active = true;
    const upiId = sellerQrInfo?.upiVpa || activeOrder?.sellerUpiId;
    const uploadedQr = sellerQrInfo?.qrImage || activeOrder?.sellerQrImage;
    if (phase === 'qr_scan' && !uploadedQr && upiId && request) {
      const upiUri = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent(
        sellerName
      )}&am=${encodeURIComponent(String(activeOrder?.amountInr || request.amountInr))}&cu=INR&tn=${encodeURIComponent(
        `RE:SOURCE ${request.resourceName.slice(0, 32)}`
      )}`;
      QRCode.toDataURL(upiUri, { width: 260, margin: 2 })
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
    if (!activeOrder || (phase !== 'pending' && phase !== 'verifying' && phase !== 'qr_scan')) return;
    const updateTimer = () => {
      const rem = Math.max(0, Math.floor((activeOrder.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0 && (phase === 'pending' || phase === 'qr_scan')) {
        setPhase('timed_out');
        setErrorMsg('Payment session timed out. Please retry.');
      }
    };
    updateTimer();
    const id = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(id);
  }, [activeOrder, phase]);

  const openRazorpayGateway = useCallback(
    async (order: PaymentOrder, rzp: NonNullable<CreatePaymentOrderResult['razorpay']>) => {
      const loaded = await loadRazorpayScript();
      const RazorpayCtor = (window as RazorpayWindow).Razorpay;
      if (!loaded || !RazorpayCtor) {
        setPhase('pending');
        setErrorMsg(
          'Could not load Razorpay Checkout (check network or ad-blocker), then click Retry Payment Window below.'
        );
        return;
      }

      const displayConfig = isUpiMethod(selectedMethod)
        ? {
            blocks: {
              upi: {
                name: `Pay via ${selectedMethod}`,
                instruments: [{ method: 'upi' }],
              },
            },
            sequence: ['block.upi'],
            preferences: { show_default_blocks: true },
          }
        : selectedMethod === 'Credit / Debit Card'
        ? {
            blocks: {
              card: { name: 'Credit / Debit Card', instruments: [{ method: 'card' }] },
            },
            sequence: ['block.card'],
            preferences: { show_default_blocks: true },
          }
        : selectedMethod === 'Net Banking'
        ? {
            blocks: {
              netbanking: { name: 'Net Banking', instruments: [{ method: 'netbanking' }] },
            },
            sequence: ['block.netbanking'],
            preferences: { show_default_blocks: true },
          }
        : {
            preferences: { show_default_blocks: true },
          };

      const instance = new RazorpayCtor({
        key: rzp.keyId,
        amount: rzp.amount,
        currency: rzp.currency,
        name: rzp.name,
        description: rzp.description,
        order_id: rzp.orderId,
        prefill: {
          ...rzp.prefill,
          ...(isUpiMethod(selectedMethod) ? { method: 'upi' } : {}),
        },
        config: {
          display: displayConfig,
        },
        notes: {
          selectedMethod,
          localOrderId: order.id,
        },
        theme: { color: '#7C3AED' },
        handler: async (response: {
          razorpay_order_id?: string;
          razorpay_payment_id?: string;
          razorpay_signature?: string;
        }) => {
          setPhase('verifying');
          setErrorMsg('');
          const verifyRes = await verifyRazorpayPayment({
            orderId: order.id,
            razorpay_order_id: String(response.razorpay_order_id || ''),
            razorpay_payment_id: String(response.razorpay_payment_id || ''),
            razorpay_signature: String(response.razorpay_signature || ''),
          });
          if (!verifyRes.ok) {
            setPhase('failed');
            setErrorMsg(verifyRes.error || 'Payment verification failed at server.');
            return;
          }
          if (verifyRes.order) setActiveOrder(verifyRes.order);
          setPhase('paid');
          onSuccess?.(verifyRes.transaction?.id || verifyRes.order?.transactionId);
        },
        modal: {
          ondismiss: () => {
            setPhase((curr) => (curr === 'paid' || curr === 'verifying' ? curr : 'pending'));
          },
        },
      });

      instance.on('payment.failed', (resp) => {
        const reason = resp?.error?.description || resp?.error?.reason || 'Payment failed or declined by bank.';
        void failPaymentOrder(order.id, reason);
        setPhase('failed');
        setErrorMsg(reason);
      });

      instance.open();
    },
    [selectedMethod, verifyRazorpayPayment, failPaymentOrder, onSuccess]
  );

  if (!request) return null;

  const isOfflineMethod =
    selectedMethod === 'Cash on Campus Handover' || selectedMethod === 'Mutual Deal (Settle with Owner)';
  const showNegotiatedBadge =
    Boolean(request.negotiationId) &&
    typeof request.listedPriceInr === 'number' &&
    request.listedPriceInr !== request.amountInr;

  const handleInitiatePayment = async () => {
    const cleanPhone = phoneInput.trim();
    const cleanWa = (whatsappInput || phoneInput).trim();
    if (request.actionType !== 'Fine' && (!cleanPhone || !cleanWa)) {
      showToast('Enter your Phone & WhatsApp number so the seller can coordinate handover.', 'error');
      return;
    }

    setPhase('initiating');
    setErrorMsg('');
    setMissingVars([]);

    const res = await createPaymentOrder({
      actionType: request.actionType,
      resourceId: request.resourceId,
      paymentMethod: selectedMethod,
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
            `${sellerName} hasn't uploaded a Payment QR Code yet. Notify ${sellerName} or switch to Campus Cash Handover.`
        );
      } else if (res.missingGatewayConfig) {
        setPhase('config_needed');
        setMissingVars(res.missingVars || ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']);
        setErrorMsg(res.error || 'Online Card/NetBanking gateway credentials are not configured yet.');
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
      if (res.order.status === 'Pending Verification') {
        setUpiRefInput(res.order.upiTransactionRef || '');
        setPhase('pending_verification');
        return;
      }
      if (res.order.gateway === 'seller_qr' || res.sellerQr) {
        setSellerQrInfo(
          res.sellerQr || {
            qrImage: res.order.sellerQrImage,
            upiVpa: res.order.sellerUpiId,
            sellerName,
            amountInr: res.order.amountInr,
          }
        );
        setPhase('qr_scan');
        return;
      }
    }

    if (res.order && res.razorpay) {
      setRzpPayload(res.razorpay);
      setPhase('pending');
      await openRazorpayGateway(res.order, res.razorpay);
    } else {
      setPhase('failed');
      setErrorMsg('Gateway order response was incomplete.');
    }
  };

  const handleSubmitQrProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    const cleanRef = upiRefInput.trim().replace(/\s+/g, '');
    if (cleanRef.length < 6) {
      setErrorMsg('Enter your UPI Transaction ID / UTR number (at least 6 characters from GPay/PhonePe/Paytm).');
      return;
    }
    setPhase('submitting_proof');
    setErrorMsg('');
    const res = await submitQrPaymentProof({
      orderId: activeOrder.id,
      upiTransactionRef: cleanRef,
      paymentProofImage: proofImage || undefined,
    });
    if (!res.ok) {
      setPhase('qr_scan');
      setErrorMsg(res.error || 'Could not submit payment proof.');
      return;
    }
    if (res.order) setActiveOrder(res.order);
    setPhase('pending_verification');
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
        showToast('Payment confirmed!');
        onSuccess?.(statusRes.order.transactionId);
      } else if (statusRes.order.status === 'Timed Out') {
        setPhase('timed_out');
        setErrorMsg('Order timed out.');
      } else if (statusRes.order.status === 'Failed') {
        setPhase('failed');
        setErrorMsg(statusRes.order.failureReason || 'Payment failed.');
      } else {
        showToast(`Current order status: ${statusRes.order.status}`);
      }
    }
  };

  const handleCancelOrder = async () => {
    if (activeOrder && activeOrder.status !== 'Paid' && activeOrder.status !== 'Pending Verification') {
      await cancelPaymentOrder(activeOrder.id);
    }
    setPhase('cancelled');
    onClose();
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const campusOfflineLabel: PaymentMethod =
    request.actionType === 'Rent' || request.actionType === 'Fine'
      ? 'Mutual Deal (Settle with Owner)'
      : 'Cash on Campus Handover';

  const displayedQrSrc = sellerQrInfo?.qrImage || activeOrder?.sellerQrImage || generatedQrDataUrl;
  const displayedUpiId = sellerQrInfo?.upiVpa || activeOrder?.sellerUpiId || preknownSellerUpi;
  const upiDeepLink = displayedUpiId
    ? `upi://pay?pa=${encodeURIComponent(displayedUpiId)}&pn=${encodeURIComponent(
        sellerName
      )}&am=${encodeURIComponent(String(activeOrder?.amountInr || request.amountInr))}&cu=INR&tn=${encodeURIComponent(
        `RE:SOURCE ${request.resourceName.slice(0, 32)}`
      )}`
    : '';

  return (
    <div className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
      <div className="w-full sm:max-w-lg glass-card-strong rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 border border-teal-400/35 shadow-2xl space-y-4 relative max-h-[94vh] overflow-y-auto">
        <button
          type="button"
          onClick={handleCancelOrder}
          className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-rose-500/30 text-slate-200"
          aria-label="Close checkout"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Simple Product + Seller + Final Price Summary */}
        <div className="space-y-2 pr-8">
          <p className="text-[11px] font-bold uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" /> Fast Student Checkout · {request.actionType}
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
                ₹{request.amountInr.toLocaleString('en-IN')}
              </span>
            </div>
          </div>

          {/* Transparent Seller Settlement Info */}
          <div
            className={`px-3 py-2 rounded-xl border text-[11px] flex items-start gap-2 ${
              sellerHasQr || sellerRouteVerified
                ? 'bg-teal-500/10 border-teal-400/35 text-teal-100'
                : 'bg-purple-500/10 border-purple-400/25 text-slate-200'
            }`}
          >
            {sellerHasQr ? (
              <QrCode className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
            ) : sellerRouteVerified ? (
              <BadgeCheck className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
            ) : (
              <Info className="w-4 h-4 text-purple-300 shrink-0 mt-0.5" />
            )}
            <span>
              {sellerHasQr
                ? `Direct Scan & Pay to ${sellerName}'s uploaded Payment QR Code — money goes straight to the seller.`
                : sellerRouteVerified
                ? `Direct Seller Settlement via Razorpay Route -> ${sellerName}.`
                : `Pay ${sellerName} directly once they upload their UPI QR Code, or pay via Campus Handover.`}
            </span>
          </div>
        </div>

        {/* Minimal Contact Inputs — ONLY shown if Phone or WhatsApp wasn't already saved on profile */}
        {needsContactInput &&
          phase !== 'paid' &&
          phase !== 'pending_verification' &&
          phase !== 'qr_scan' &&
          phase !== 'submitting_proof' && (
            <div className="p-3 rounded-2xl bg-[#0A081C] border border-purple-400/25 space-y-2 text-xs">
              <p className="font-semibold text-purple-200">
                Quick Contact Info (saved to your profile for {sellerName} to coordinate pickup)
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

        {/* Mobile-Friendly UPI & Method Selection */}
        {phase !== 'paid' &&
          phase !== 'pending_verification' &&
          phase !== 'qr_scan' &&
          phase !== 'submitting_proof' && (
            <div className="space-y-3">
              <div>
                <p className="text-xs font-bold text-purple-200 mb-2 flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-teal-300" /> Pay via Seller QR Code (Any UPI App)
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {UPI_APPS.map((app) => {
                    const active = selectedMethod === app.method;
                    return (
                      <button
                        type="button"
                        key={app.method}
                        disabled={phase === 'initiating' || phase === 'verifying'}
                        onClick={() => {
                          setSelectedMethod(app.method);
                          if (
                            phase === 'config_needed' ||
                            phase === 'qr_missing' ||
                            phase === 'failed' ||
                            phase === 'timed_out'
                          ) {
                            setPhase('ready');
                            setErrorMsg('');
                          }
                        }}
                        className={`p-3 rounded-2xl border text-left transition min-h-[58px] flex flex-col justify-center ${
                          active
                            ? 'bg-teal-500/20 border-teal-400 text-white shadow-lg shadow-teal-500/10'
                            : `bg-[#0A081C] border-white/10 text-slate-200 hover:${app.accent}`
                        }`}
                      >
                        <span className="text-sm font-extrabold leading-tight">{app.shortName}</span>
                        <span className="text-[10px] text-slate-400 mt-0.5">{app.subtitle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="text-[11px] font-semibold text-slate-400 mb-1.5">Other Options</p>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <button
                    type="button"
                    disabled={phase === 'initiating' || phase === 'verifying'}
                    onClick={() => {
                      setSelectedMethod('Credit / Debit Card');
                      if (phase === 'config_needed' || phase === 'qr_missing' || phase === 'failed') {
                        setPhase('ready');
                        setErrorMsg('');
                      }
                    }}
                    className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                      selectedMethod === 'Credit / Debit Card'
                        ? 'bg-purple-500/25 border-purple-400 text-white font-bold'
                        : 'bg-[#0A081C] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <CreditCard className="w-4 h-4 text-purple-300" />
                    <span className="text-[11px]">Card</span>
                  </button>
                  <button
                    type="button"
                    disabled={phase === 'initiating' || phase === 'verifying'}
                    onClick={() => {
                      setSelectedMethod('Net Banking');
                      if (phase === 'config_needed' || phase === 'qr_missing' || phase === 'failed') {
                        setPhase('ready');
                        setErrorMsg('');
                      }
                    }}
                    className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                      selectedMethod === 'Net Banking'
                        ? 'bg-cyan-500/25 border-cyan-400 text-white font-bold'
                        : 'bg-[#0A081C] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <Landmark className="w-4 h-4 text-cyan-300" />
                    <span className="text-[11px]">NetBanking</span>
                  </button>
                  <button
                    type="button"
                    disabled={phase === 'initiating' || phase === 'verifying'}
                    onClick={() => {
                      setSelectedMethod(campusOfflineLabel);
                      if (phase === 'config_needed' || phase === 'qr_missing' || phase === 'failed') {
                        setPhase('ready');
                        setErrorMsg('');
                      }
                    }}
                    className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center gap-1 ${
                      isOfflineMethod
                        ? 'bg-amber-500/20 border-amber-400 text-amber-100 font-bold'
                        : 'bg-[#0A081C] border-white/10 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <Handshake className="w-4 h-4 text-amber-300" />
                    <span className="text-[11px]">Campus Cash</span>
                  </button>
                </div>
              </div>
            </div>
          )}

        {/* SELLER QR SCAN & PAY STAGE */}
        {(phase === 'qr_scan' || phase === 'submitting_proof') && activeOrder && (
          <div className="p-4 rounded-2xl bg-[#0A081C] border border-teal-400/40 space-y-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-teal-300 flex items-center gap-1.5">
                <QrCode className="w-4 h-4" /> Scan {sellerName}&apos;s QR Code &amp; Pay
              </span>
              <span className="font-mono-num text-amber-300 font-bold flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" /> {mins}:{secs}
              </span>
            </div>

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
                  <span>Loading QR Code...</span>
                </div>
              )}
              <div className="text-center space-y-0.5">
                <p className="text-xs font-bold text-slate-600">Pay Exact Amount to {sellerName}</p>
                <p className="text-2xl font-black text-slate-950 font-mono-num">
                  ₹{activeOrder.amountInr.toLocaleString('en-IN')}
                </p>
                {displayedUpiId && (
                  <p className="text-[11px] font-mono-num text-slate-700 font-semibold">{displayedUpiId}</p>
                )}
              </div>
            </div>

            {/* Quick Mobile Helpers: Save QR for "Scan from Gallery" + Copy UPI + Open UPI App */}
            <div className="flex flex-wrap gap-2">
              {displayedQrSrc && (
                <a
                  href={displayedQrSrc}
                  download={`RE-SOURCE-${sellerName.replace(/\s+/g, '-')}-QR.png`}
                  className="flex-1 min-w-[130px] py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white font-bold flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5 text-teal-300" /> Save QR to Scan
                </a>
              )}
              {displayedUpiId && (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(displayedUpiId);
                    showToast(`Copied UPI ID: ${displayedUpiId}`);
                  }}
                  className="py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-purple-200 font-bold flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" /> Copy UPI
                </button>
              )}
              {upiDeepLink && (
                <a
                  href={upiDeepLink}
                  className="py-2 px-3 rounded-xl bg-teal-500/25 hover:bg-teal-500/35 border border-teal-400/40 text-teal-100 font-bold flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" /> Open UPI App
                </a>
              )}
            </div>

            {/* Submit UTR / Screenshot Proof */}
            <form onSubmit={handleSubmitQrProof} className="space-y-2.5 pt-2 border-t border-white/10">
              <div>
                <label className="text-[11px] font-bold text-teal-200 block mb-1">
                  After paying ₹{activeOrder.amountInr}, enter UPI Transaction ID / UTR Number:
                </label>
                <input
                  required
                  value={upiRefInput}
                  onChange={(e) => {
                    setUpiRefInput(e.target.value);
                    setErrorMsg('');
                  }}
                  placeholder="e.g. 429812345678 (12-digit UTR in GPay/PhonePe/Paytm)"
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

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={phase === 'submitting_proof'}
                  className="flex-1 py-3 px-4 rounded-xl gradient-btn text-white font-extrabold flex items-center justify-center gap-2 disabled:opacity-60 min-h-[46px]"
                >
                  {phase === 'submitting_proof' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Sending Proof...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" /> I&apos;ve Paid · Submit Proof
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPhase('ready');
                    setErrorMsg('');
                  }}
                  className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 font-semibold"
                >
                  Back
                </button>
              </div>
            </form>
          </div>
        )}

        {/* QR MISSING PROMPT */}
        {phase === 'qr_missing' && (
          <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs space-y-2.5">
            <p className="font-bold text-amber-200 flex items-center gap-1.5">
              <QrCode className="w-4 h-4 shrink-0" /> Seller Payment QR Code Not Uploaded Yet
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
                {notifiedSellerQr ? `Notified ${sellerName}` : `Notify ${sellerName} to Upload QR`}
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

        {/* Gateway Secrets Setup Explanation (Card / NetBanking fallback) */}
        {phase === 'config_needed' && (
          <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs space-y-2.5">
            <p className="font-bold text-amber-200 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" /> Card / NetBanking Gateway Not Configured
            </p>
            <p className="text-slate-200 leading-relaxed">{errorMsg}</p>
            {missingVars.length > 0 && (
              <p className="text-[11px] font-mono-num text-amber-300">
                Optional Gateway Secrets: {missingVars.join(', ')}
              </p>
            )}
            <div className="flex flex-col sm:flex-row gap-2">
              {sellerHasQr && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedMethod('Google Pay (GPay)');
                    setPhase('ready');
                    setErrorMsg('');
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-teal-500 text-slate-950 font-bold"
                >
                  Pay via Seller QR Code
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedMethod(campusOfflineLabel);
                  setPhase('ready');
                  setErrorMsg('');
                }}
                className="flex-1 py-2.5 rounded-xl bg-amber-400 text-slate-950 font-bold"
              >
                Switch to {campusOfflineLabel}
              </button>
            </div>
          </div>
        )}

        {errorMsg && phase !== 'config_needed' && phase !== 'qr_missing' && phase !== 'qr_scan' && (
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
                <RotateCcw className="w-3.5 h-3.5" /> Try Again or Switch App
              </button>
            )}
          </div>
        )}

        {/* Pending Gateway Window (Razorpay fallback for Cards / NetBanking) */}
        {phase === 'pending' && activeOrder && (
          <div className="p-4 rounded-2xl bg-[#0A081C] border border-purple-400/35 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-purple-200 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-amber-300" /> Complete Payment in {selectedMethod}
              </span>
              <span className="font-mono-num text-amber-300 font-bold">
                {mins}:{secs}
              </span>
            </div>

            {rzpPayload && (
              <button
                type="button"
                onClick={() => void openRazorpayGateway(activeOrder, rzpPayload)}
                className="w-full py-3 rounded-xl gradient-btn text-white font-bold flex items-center justify-center gap-2 min-h-[46px]"
              >
                <Wallet className="w-4 h-4" /> Open {selectedMethod} Checkout Window
              </button>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleCheckStatus}
                className="py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 font-semibold flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Check Status
              </button>
              <button
                type="button"
                onClick={() => {
                  setPhase('ready');
                  setErrorMsg('');
                }}
                className="py-2.5 px-3 rounded-xl bg-white/10 hover:bg-white/15 text-slate-200 font-semibold"
              >
                Switch Method
              </button>
            </div>
          </div>
        )}

        {phase === 'verifying' && (
          <div className="p-4 rounded-2xl bg-purple-500/15 border border-purple-400/40 text-xs text-purple-100 flex items-center gap-2.5">
            <Loader2 className="w-5 h-5 animate-spin text-teal-300 shrink-0" />
            <span>Verifying payment and updating order record...</span>
          </div>
        )}

        {phase === 'pending_verification' && (
          <div className="p-5 rounded-2xl bg-teal-500/15 border border-teal-400/40 text-center space-y-2.5">
            <CheckCircle2 className="w-11 h-11 text-teal-300 mx-auto" />
            <p className="text-lg font-black text-white">Payment Proof Sent to {sellerName}!</p>
            <p className="text-xs text-slate-200 leading-relaxed">
              {sellerName} has been notified to check their UPI app and confirm receipt of ₹
              {(activeOrder?.amountInr || request.amountInr).toLocaleString('en-IN')}.
            </p>
            <div className="p-2.5 rounded-xl bg-[#0A081C] border border-white/10 text-[11px] text-slate-300 space-y-1 font-mono-num">
              <div>Order: {activeOrder?.id}</div>
              {(activeOrder?.upiTransactionRef || upiRefInput) && (
                <div className="text-teal-300">UTR / Ref: {activeOrder?.upiTransactionRef || upiRefInput}</div>
              )}
              <div className="text-amber-300">Status: Awaiting Seller Confirmation</div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleCheckStatus}
                className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-slate-200 flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  onSuccess?.(activeOrder?.transactionId);
                  onClose();
                }}
                className="flex-1 py-3 rounded-xl gradient-btn text-sm font-bold text-white"
              >
                Done
              </button>
            </div>
          </div>
        )}

        {phase === 'paid' && (
          <div className="p-5 rounded-2xl bg-teal-500/15 border border-teal-400/40 text-center space-y-2.5">
            <CheckCircle2 className="w-11 h-11 text-teal-300 mx-auto" />
            <p className="text-lg font-black text-white">
              {isOfflineMethod ? 'Campus Order Confirmed!' : 'Payment Verified & Confirmed!'}
            </p>
            <p className="text-xs text-slate-200">
              Seller <strong className="text-white">{sellerName}</strong> has been notified.
            </p>
            <div className="p-2.5 rounded-xl bg-[#0A081C] border border-white/10 text-[11px] text-slate-300 space-y-1 font-mono-num">
              <div>Order: {activeOrder?.id}</div>
              {(activeOrder?.gatewayPaymentId || activeOrder?.upiTransactionRef) && (
                <div>Ref: {activeOrder.gatewayPaymentId || activeOrder.upiTransactionRef}</div>
              )}
              {activeOrder?.settlementStatus && (
                <div className="text-teal-300">
                  Settlement: {activeOrder.settlementStatus}
                  {activeOrder.razorpayTransferId ? ` (${activeOrder.razorpayTransferId})` : ''}
                </div>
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

        {/* Primary Thumb-Friendly Pay CTA */}
        {phase !== 'paid' &&
          phase !== 'pending_verification' &&
          phase !== 'qr_scan' &&
          phase !== 'submitting_proof' &&
          phase !== 'pending' &&
          phase !== 'verifying' && (
            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={phase === 'initiating'}
                onClick={handleInitiatePayment}
                className="flex-1 py-3.5 px-4 rounded-2xl gradient-btn text-sm sm:text-base font-extrabold text-white flex items-center justify-center gap-2 disabled:opacity-60 min-h-[48px]"
              >
                {phase === 'initiating' ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Loading Checkout...
                  </>
                ) : isOfflineMethod ? (
                  <>Confirm Handover · ₹{request.amountInr.toLocaleString('en-IN')}</>
                ) : isUpiMethod(selectedMethod) ? (
                  <>
                    <QrCode className="w-4 h-4" /> Scan QR &amp; Pay ₹{request.amountInr.toLocaleString('en-IN')}
                  </>
                ) : (
                  <>
                    Pay ₹{request.amountInr.toLocaleString('en-IN')} with {selectedMethod}
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleCancelOrder}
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
