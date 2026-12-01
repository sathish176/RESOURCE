import React, { useState, useEffect, useCallback } from 'react';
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

const UPI_APPS: Array<{
  method: PaymentMethod;
  shortName: string;
  subtitle: string;
  accent: string;
}> = [
  {
    method: 'Google Pay (GPay)',
    shortName: 'Google Pay',
    subtitle: 'Instant UPI App / QR',
    accent: 'border-teal-400/50 text-teal-200',
  },
  {
    method: 'PhonePe',
    shortName: 'PhonePe',
    subtitle: 'Instant UPI App / QR',
    accent: 'border-purple-400/50 text-purple-200',
  },
  {
    method: 'Paytm',
    shortName: 'Paytm',
    subtitle: 'Instant UPI App / QR',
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
    'ready' | 'initiating' | 'pending' | 'verifying' | 'paid' | 'failed' | 'cancelled' | 'timed_out' | 'config_needed'
  >('ready');
  const [activeOrder, setActiveOrder] = useState<PaymentOrder | null>(null);
  const [rzpPayload, setRzpPayload] = useState<CreatePaymentOrderResult['razorpay'] | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [missingVars, setMissingVars] = useState<string[]>([]);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);

  const matchedResource = request ? resources.find((r) => r.id === request.resourceId) : undefined;
  const sellerName = request?.sellerName || matchedResource?.sellerName || 'Campus Seller';
  const sellerDept = request?.sellerDepartment || matchedResource?.department;
  const sellerRouteVerified = request?.sellerRouteVerified ?? Boolean(matchedResource?.sellerRouteVerified);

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
      setRzpPayload(null);
      setErrorMsg('');
      setMissingVars([]);
      setSecondsLeft(0);
    }
  }, [request, user?.phone, user?.whatsapp]);

  useEffect(() => {
    if (!activeOrder || (phase !== 'pending' && phase !== 'verifying')) return;
    const updateTimer = () => {
      const rem = Math.max(0, Math.floor((activeOrder.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0 && phase === 'pending') {
        setPhase('timed_out');
        setErrorMsg('Payment session timed out after 10 minutes. Please retry.');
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

      // Focus the checkout experience on the student's chosen method (UPI app intent / QR, Card, or NetBanking)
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
      if (res.missingGatewayConfig) {
        setPhase('config_needed');
        setMissingVars(res.missingVars || ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']);
        setErrorMsg(res.error || 'Online payment gateway credentials are not configured yet.');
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
        setErrorMsg('Order timed out after 10 minutes.');
      } else if (statusRes.order.status === 'Failed') {
        setPhase('failed');
        setErrorMsg(statusRes.order.failureReason || 'Payment failed.');
      } else {
        showToast(`Current gateway status: ${statusRes.order.status}`, 'error');
      }
    }
  };

  const handleCancelOrder = async () => {
    if (activeOrder && activeOrder.status !== 'Paid') {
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
              sellerRouteVerified
                ? 'bg-teal-500/10 border-teal-400/35 text-teal-100'
                : 'bg-purple-500/10 border-purple-400/25 text-slate-200'
            }`}
          >
            {sellerRouteVerified ? (
              <BadgeCheck className="w-4 h-4 text-teal-300 shrink-0 mt-0.5" />
            ) : (
              <Info className="w-4 h-4 text-purple-300 shrink-0 mt-0.5" />
            )}
            <span>
              {sellerRouteVerified
                ? `Direct Seller Settlement via Razorpay Route -> ${sellerName}. Payment transfers to ${sellerName}'s verified payout account.`
                : `Order linked to ${sellerName}. Online payments settle via RE:SOURCE's Razorpay merchant account (Razorpay Route direct transfer activates once ${sellerName} completes Route KYC).`}
            </span>
          </div>
        </div>

        {/* Minimal Contact Inputs — ONLY shown if Phone or WhatsApp wasn't already saved on profile */}
        {needsContactInput && phase !== 'paid' && (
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
        {phase !== 'paid' && (
          <div className="space-y-3">
            <div>
              <p className="text-xs font-bold text-purple-200 mb-2 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-teal-300" /> Pay Quickly via UPI App or QR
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
                        if (phase === 'config_needed' || phase === 'failed' || phase === 'timed_out') {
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
                    if (phase === 'config_needed' || phase === 'failed') {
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
                    if (phase === 'config_needed' || phase === 'failed') {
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
                    if (phase === 'config_needed' || phase === 'failed') {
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

        {/* Gateway Secrets Setup Explanation (Honest Fallback, No Fake Confirmation) */}
        {phase === 'config_needed' && (
          <div className="p-4 rounded-2xl bg-amber-500/15 border border-amber-400/40 text-xs space-y-2.5">
            <p className="font-bold text-amber-200 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" /> Online Payment Gateway Not Configured Yet
            </p>
            <p className="text-slate-200 leading-relaxed">{errorMsg}</p>
            {missingVars.length > 0 && (
              <p className="text-[11px] font-mono-num text-amber-300">
                Required Server Secrets: {missingVars.join(', ')}
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                setSelectedMethod(campusOfflineLabel);
                setPhase('ready');
                setErrorMsg('');
              }}
              className="w-full py-2.5 rounded-xl bg-amber-400 text-slate-950 font-bold"
            >
              Switch to {campusOfflineLabel} (Pay in Person)
            </button>
          </div>
        )}

        {errorMsg && phase !== 'config_needed' && (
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

        {/* Pending Gateway Window (Mobile UPI Intent / Desktop QR via Razorpay) */}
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
            <p className="text-slate-300 leading-relaxed">
              On mobile, Razorpay opens your selected UPI app directly. On desktop, scan the dynamic order QR code inside the Razorpay window.
            </p>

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
            <span>Verifying payment with Razorpay and confirming seller settlement record...</span>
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
              {activeOrder?.gatewayPaymentId && <div>Gateway Ref: {activeOrder.gatewayPaymentId}</div>}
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
        {phase !== 'paid' && phase !== 'pending' && phase !== 'verifying' && (
          <div className="flex gap-2.5 pt-1">
            <button
              type="button"
              disabled={phase === 'initiating'}
              onClick={handleInitiatePayment}
              className="flex-1 py-3.5 px-4 rounded-2xl gradient-btn text-sm sm:text-base font-extrabold text-white flex items-center justify-center gap-2 disabled:opacity-60 min-h-[48px]"
            >
              {phase === 'initiating' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Opening {selectedMethod}...
                </>
              ) : isOfflineMethod ? (
                <>Confirm Handover · ₹{request.amountInr.toLocaleString('en-IN')}</>
              ) : (
                <>
                  Pay ₹{request.amountInr.toLocaleString('en-IN')} with {selectedMethod.replace(' (GPay)', '')}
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
