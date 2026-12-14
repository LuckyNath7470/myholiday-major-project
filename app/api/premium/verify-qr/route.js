
import {
  createHash,
  createHmac,
  timingSafeEqual
} from 'node:crypto'

import { createAdminClient } from '@/lib/supabase/admin'
import { createRazorpayClient } from '@/lib/razorpay'

export const runtime = 'nodejs'

export async function POST(request) {
  try {
    const {
      token,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = await request.json()

    // Validate incoming payment details

    if (
      typeof token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(token) ||
      typeof razorpay_order_id !== 'string' ||
      typeof razorpay_payment_id !== 'string' ||
      typeof razorpay_signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(razorpay_signature)
    ) {
      return Response.json(
        { error: 'Invalid payment details' },
        { status: 400 }
      )
    }

    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const admin = createAdminClient()

    // Find the original desktop user's order

    const { data: order, error } = await admin
      .from('premium_payments')
      .select('*')
      .eq('qr_token_hash', tokenHash)
      .eq('order_id', razorpay_order_id)
      .maybeSingle()

    if (error) throw error

    if (!order) {
      return Response.json(
        { error: 'Invalid payment order' },
        { status: 404 }
      )
    }

    // Verify Razorpay signature

    const expectedSignature = createHmac(
      'sha256',
      process.env.RAZORPAY_KEY_SECRET
    )
      .update(`${order.order_id}|${razorpay_payment_id}`)
      .digest('hex')

    const validSignature = timingSafeEqual(
      Buffer.from(expectedSignature, 'hex'),
      Buffer.from(razorpay_signature, 'hex')
    )

    if (!validSignature) {
      return Response.json(
        { error: 'Invalid payment signature' },
        { status: 400 }
      )
    }

    // Verify actual payment from Razorpay

    const razorpay = createRazorpayClient()

    const payment = await razorpay.payments.fetch(
      razorpay_payment_id
    )

    if (
      payment.status !== 'captured' ||
      payment.order_id !== order.order_id ||
      payment.amount !== 9900 ||
      payment.currency !== 'INR' ||
      Number(payment.amount_refunded || 0) !== 0
    ) {
      return Response.json(
        { error: 'Payment not confirmed' },
        { status: 400 }
      )
    }

    // Activate original desktop user's membership

    const { error: activationError } = await admin.rpc(
      'activate_premium',
      {
        p_user_id: order.user_id,
        p_order_id: order.order_id,
        p_payment_id: razorpay_payment_id
      }
    )

    if (activationError) throw activationError

    console.log('[QR Payment] Premium activated')

    return Response.json({
      success: true,
      message: 'Premium activated successfully'
    })

  } catch (error) {
    console.error('[QR Verification]', error.message)

    return Response.json(
      { error: 'Payment verification failed' },
      { status: 500 }
    )
  }
}
