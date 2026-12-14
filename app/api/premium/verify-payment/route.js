
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createRazorpayClient } from '@/lib/razorpay'

export const runtime = 'nodejs'

export async function POST(request) {
  try {
    const supabase = await createSupabaseServerClient()

    const {
      data: { user },
      error: authError
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return Response.json(
        { error: 'Please log in first' },
        { status: 401 }
      )
    }

    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = await request.json()

    if (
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

    // Find the user's original payment order

    const { data: order, error: orderError } =
      await supabase
        .from('premium_payments')
        .select('*')
        .eq('order_id', razorpay_order_id)
        .eq('user_id', user.id)
        .maybeSingle()

    if (orderError) {
      throw orderError
    }

    if (!order) {
      return Response.json(
        { error: 'Payment order not found' },
        { status: 404 }
      )
    }

    // Verify Razorpay payment signature

    const generatedSignature = createHmac(
      'sha256',
      process.env.RAZORPAY_KEY_SECRET
    )
      .update(`${order.order_id}|${razorpay_payment_id}`)
      .digest('hex')

    const isValid = timingSafeEqual(
      Buffer.from(generatedSignature, 'hex'),
      Buffer.from(razorpay_signature, 'hex')
    )

    if (!isValid) {
      return Response.json(
        { error: 'Invalid payment signature' },
        { status: 400 }
      )
    }

    // Confirm actual payment status from Razorpay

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
        { error: 'Payment has not been confirmed' },
        { status: 400 }
      )
    }

    // Activate premium membership

    const admin = createAdminClient()

    const { error: activationError } = await admin.rpc(
      'activate_premium',
      {
        p_user_id: user.id,
        p_order_id: order.order_id,
        p_payment_id: razorpay_payment_id
      }
    )

    if (activationError) {
      throw activationError
    }

    console.log('[Payment] Premium activated')

    return Response.json({
      success: true,
      isPremium: true,
      message: 'Premium membership activated'
    })

  } catch (error) {
    console.error('[Payment Verification]', error.message)

    return Response.json(
      { error: 'Payment verification failed' },
      { status: 500 }
    )
  }
}
