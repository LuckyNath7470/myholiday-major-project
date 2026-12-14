
'use client'

import { useEffect, useState, useRef } from 'react'
import Script from 'next/script'
import {
  Crown,
  LockKeyhole,
  CheckCircle2,
  LoaderCircle
} from 'lucide-react'

export default function MobilePaymentPage() {

  const [token, setToken] = useState('')
  const [order, setOrder] = useState(null)
  const [loading, setLoading] = useState(true)
  const [scriptReady, setScriptReady] = useState(false)
  const [processing, setProcessing] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')

  const paymentLock = useRef(false)

  useEffect(() => {
    async function loadPayment() {
      try {
        const qrToken = window.location.hash.slice(1)

        if (!qrToken) {
          throw new Error('Invalid payment link')
        }

        setToken(qrToken)

        const response = await fetch(
          '/api/premium/qr-details',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              token: qrToken
            })
          }
        )

        const data = await response.json()

        if (!response.ok || !data.success) {
          throw new Error(
            data.error || 'Unable to load payment'
          )
        }

        setOrder(data)

      } catch (err) {
        setError(err.message)

      } finally {
        setLoading(false)
      }
    }

    loadPayment()
  }, [])

  async function handlePayment() {

    if (paymentLock.current || !order) return

    if (Date.now() >= new Date(order.expiresAt).getTime()) {
      setError('QR expired. Generate a new QR.')
      return
    }

    if (!window.Razorpay) {
      setError('Payment gateway is not ready')
      return
    }

    paymentLock.current = true
    setProcessing(true)
    setError('')

    function releasePayment() {
      paymentLock.current = false
      setProcessing(false)
    }

    try {
      const options = {
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        order_id: order.orderId,

        name: 'MyHoliday',
        description: 'Lifetime Premium Membership',

        theme: {
          color: '#B6824B'
        },

        handler: async function (paymentResponse) {
          try {
            const response = await fetch(
              '/api/premium/verify-qr',
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                  ...paymentResponse,
                  token
                })
              }
            )

            const result = await response.json()

            if (!response.ok || !result.success) {
              throw new Error(
                result.error || 'Verification failed'
              )
            }

            setSuccess(true)

          } catch (err) {
            setError(err.message)

          } finally {
            releasePayment()
          }
        },

        modal: {
          ondismiss: releasePayment
        }
      }

      const razorpay = new window.Razorpay(options)

      razorpay.on('payment.failed', function (response) {
        setError(
          response.error?.description || 'Payment failed'
        )
      })

      razorpay.open()

    } catch (err) {
      setError(err.message)
      releasePayment()
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5f1eb] p-5">

      <Script
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onReady={() => setScriptReady(true)}
        onError={() => setError('Unable to load Razorpay')}
      />

      <div className="w-full max-w-md rounded-3xl bg-white p-7 text-center shadow-xl">

        {success ? (
          <>
            <CheckCircle2
              size={72}
              className="mx-auto mb-5 text-green-600"
            />

            <h1 className="text-2xl font-bold">
              Payment Successful!
            </h1>

            <p className="mt-3 text-gray-600">
              Your MyHoliday Premium membership
              has been activated.
            </p>

            <p className="mt-5 text-sm text-[#b6824b]">
              You can now return to your computer.
            </p>
          </>
        ) : (
          <>
            <Crown
              size={48}
              className="mx-auto mb-4 text-[#b6824b]"
            />

            <h1 className="text-2xl font-bold">
              MyHoliday Premium
            </h1>

            <p className="mt-2 text-gray-500">
              Unlock your personal AI travel planner
            </p>

            <div className="my-6 border-y py-6">
              <span className="text-4xl font-bold">
                ₹99
              </span>

              <p className="mt-2 text-sm text-gray-500">
                One-time payment · Lifetime access
              </p>
            </div>

            {loading ? (
              <LoaderCircle
                className="mx-auto animate-spin text-[#b6824b]"
              />
            ) : order && (
              <button
                onClick={handlePayment}
                disabled={!scriptReady || processing}
                className="w-full rounded-xl bg-[#b6824b] py-4 font-semibold text-white transition-all hover:bg-[#a5723c] disabled:opacity-50"
              >
                {processing
                  ? 'Processing...'
                  : 'Pay ₹99'}
              </button>
            )}

            {error && (
              <p className="mt-4 text-sm text-red-600">
                {error}
              </p>
            )}

            <p className="mt-4 flex items-center justify-center gap-1 text-xs text-gray-500">
              <LockKeyhole size={13} />
              Razorpay Test Mode
            </p>

            <p className="mt-2 text-xs text-gray-400">
              No real money will be deducted.
            </p>
          </>
        )}

      </div>
    </main>
  )
}
