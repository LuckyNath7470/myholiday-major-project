
'use client'

import {
  Crown,
  Sparkles,
  CheckCircle2,
  X,
  LockKeyhole,
  QrCode
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState, useRef, useEffect } from 'react'
import Script from 'next/script'

export default function PremiumUpgradeModal() {
  const router = useRouter()
  
const [isLoading, setIsLoading] = useState(false)
const [scriptReady, setScriptReady] = useState(false)
const [paymentError, setPaymentError] = useState('')
const [qrData, setQrData] = useState(null)
const [qrLoading, setQrLoading] = useState(false)
const paymentLock = useRef(false)

useEffect(() => {
  if (!qrData) return

  let active = true
  let checking = false

  const interval = setInterval(async () => {
    if (!active || checking) return

    if (Date.now() >= new Date(qrData.expiresAt).getTime()) {
      clearInterval(interval)
      setQrData(null)
      setPaymentError('QR expired. Please generate a new QR.')
      return
    }

    checking = true

    try {
      const response = await fetch('/api/premium/status', {
        cache: 'no-store'
      })

      if (!response.ok) return

      const data = await response.json()

      if (active && data.isPremium) {
        clearInterval(interval)
        window.location.reload()
      }

    } catch (error) {
      console.error('Membership status check failed')
    } finally {
      checking = false
    }

  }, 3000)

  return () => {
    active = false
    clearInterval(interval)
  }

}, [qrData])


async function handlePayment() {
  if (paymentLock.current) return

  paymentLock.current = true
  setIsLoading(true)
  setPaymentError('')

  function releasePayment() {
    paymentLock.current = false
    setIsLoading(false)
  }

  try {
    if (!window.Razorpay) {
      throw new Error('Payment gateway is not loaded')
    }

    const response = await fetch('/api/premium/create-order', {
      method: 'POST'
    })

    const order = await response.json()

    if (!response.ok || !order.success) {
      throw new Error(order.error || 'Unable to create order')
    }

    const options = {
      key: order.keyId,
      amount: order.amount,
      currency: order.currency,
      name: 'MyHoliday',
      description: 'Lifetime Premium Membership',
      order_id: order.orderId,

      theme: {
        color: '#B6824B'
      },

      handler: async function (paymentResponse) {
        try {
          const verifyResponse = await fetch(
            '/api/premium/verify-payment',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify(paymentResponse)
            }
          )

          const result = await verifyResponse.json()

          if (!verifyResponse.ok || !result.success) {
            throw new Error(
              result.error || 'Payment verification failed'
            )
          }

          window.location.reload()

        } catch (error) {
          setPaymentError(error.message)
          releasePayment()
        }
      },

      modal: {
        ondismiss: function () {
          releasePayment()
        }
      }
    }

    const razorpay = new window.Razorpay(options)

    razorpay.on('payment.failed', function (response) {
      setPaymentError(
        response.error?.description || 'Payment failed'
      )
    })

    razorpay.open()

  } catch (error) {
    setPaymentError(error.message)
    releasePayment()
  }
}
async function handleQRPayment() {
  if (paymentLock.current) return

  paymentLock.current = true
  setQrLoading(true)
  setPaymentError('')

  try {
    const response = await fetch('/api/premium/create-qr', {
      method: 'POST'
    })

    const data = await response.json()

    if (!response.ok || !data.success) {
      throw new Error(data.error || 'Unable to generate QR')
    }

    setQrData(data)

  } catch (error) {
    setPaymentError(error.message)

  } finally {
    setQrLoading(false)
    paymentLock.current = false
  }
}

  const features = [
    'AI-powered travel planning',
    'Personalized day-wise itineraries',
    'Smart budget recommendations',
    'Customize your trips with AI',
    'Lifetime premium access'
  ]

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
       <Script
      src="https://checkout.razorpay.com/v1/checkout.js"
      strategy="afterInteractive"
      onReady={() => setScriptReady(true)}
      onError={() => setPaymentError('Unable to load payment gateway')}
      />
      <div className="premium-modal relative w-full max-w-md max-h-[90vh] overflow-y-auto rounded-3xl bg-[#faf8f4] p-7 shadow-2xl">

        <button
          onClick={() => router.push('/destinations')}
          aria-label="Close premium popup"
          className="absolute right-4 top-4 rounded-full p-2 text-gray-500 hover:bg-gray-200 transition-colors"
        >
          <X size={20} />
        </button>

        <div className="flex flex-col items-center text-center">

          <div className="mb-4 flex h-20 w-20 items-center justify-center rounded-full bg-[#c58b4e]/15">
            <Crown size={40} className="text-[#c58b4e]" />
          </div>

          <span className="text-xs font-bold tracking-[0.2em] text-[#b6824b]">
            MYHOLIDAY PREMIUM
          </span>

          <h2 className="mt-3 text-2xl font-bold text-[#222]">
            Unlock Your Next Adventure
          </h2>

          <p className="mt-2 text-sm text-gray-500">
            Travel smarter with your personal AI travel companion.
          </p>

        </div>

        <div className="my-6 space-y-3 border-y border-[#e8e0d5] py-5">

          {features.map((feature) => (
            <div
              key={feature}
              className="flex items-center gap-3 text-sm text-gray-700"
            >
              <CheckCircle2
                size={18}
                className="shrink-0 text-[#b6824b]"
              />
              {feature}
            </div>
          ))}

        </div>

        <div className="mb-5 text-center">
          <span className="text-4xl font-bold text-[#222]">
            ₹99
          </span>

          <p className="mt-1 text-sm text-gray-500">
            One-time payment · Lifetime access
          </p>
        </div>

        <button
  onClick={handlePayment}
  disabled={isLoading || !scriptReady}
  className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#b6824b] px-5 py-4 font-semibold text-white transition-all hover:bg-[#a5723c] hover:shadow-lg active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
>
  <Sparkles size={19} />

  {isLoading
    ? 'Processing...'
    : 'Upgrade to Premium'}
</button>

<button
  onClick={handleQRPayment}
  disabled={qrLoading || isLoading || Boolean(qrData)}
  className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-[#b6824b] px-5 py-3 font-semibold text-[#b6824b] transition-all hover:bg-[#b6824b]/10 disabled:opacity-60"
>
  <QrCode size={20} />
  {qrLoading ? 'Generating QR...' : 'Scan & Pay'}
</button>

{qrData && (
  <div className="mt-5 rounded-2xl border border-[#e8e0d5] bg-white p-5 text-center">

    <h3 className="font-bold text-[#222]">
      Scan to Unlock Premium
    </h3>

    <p className="mt-2 text-2xl font-bold">
      ₹99
    </p>

    <img
      src={qrData.qrCode}
      alt="MyHoliday premium test payment QR code"
      className="mx-auto my-4 h-48 w-48"
    />

    <p className="text-sm text-gray-600">
      Scan using your mobile camera
    </p>

    <p className="mt-2 text-xs text-gray-500">
      Valid until {
        new Date(qrData.expiresAt).toLocaleTimeString()
      }
    </p>

    <div className="mt-4 flex items-center justify-center gap-2 text-sm text-[#b6824b]">
      <span className="h-2 w-2 animate-pulse rounded-full bg-[#b6824b]" />
      Waiting for payment...
    </div>

    <p className="mt-3 text-xs text-gray-400">
      Test Mode · No real money deducted
    </p>

    <button
      onClick={() => setQrData(null)}
      className="mt-4 text-sm text-gray-500 hover:text-gray-900"
    >
      Close QR
    </button>

  </div>
)}

{paymentError && (
  <p className="mt-3 text-center text-sm text-red-600">
    {paymentError}
  </p>
)}

        <p className="mt-3 flex items-center justify-center gap-1 text-center text-xs text-gray-500">
          <LockKeyhole size={12} />
          Test payment. No real money deducted.
        </p>

        <button
          onClick={() => router.push('/destinations')}
          className="mt-5 w-full text-center text-sm text-gray-500 hover:text-gray-900 transition-colors"
        >
          Maybe later
        </button>

      </div>

      <style jsx>{`
        .premium-modal {
          animation: premiumEnter 0.35s ease-out;
        }

        @keyframes premiumEnter {
          from {
            opacity: 0;
            transform: translateY(25px) scale(0.95);
          }

          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .premium-modal {
            animation: none;
          }
        }
      `}</style>

    </div>
  )
}
