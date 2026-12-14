
import { randomUUID } from 'node:crypto'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { createRazorpayClient } from '@/lib/razorpay'

export const runtime = 'nodejs'

export async function POST() {
  try {
    const supabase = await createSupabaseServerClient()

    // Verify logged-in user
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

    // Check existing membership
    const { data: membership, error: membershipError } =
      await supabase
        .from('premium_memberships')
        .select('plan')
        .eq('user_id', user.id)
        .maybeSingle()

    if (membershipError) {
      throw membershipError
    }

    if (membership?.plan === 'premium') {
      return Response.json(
        { error: 'You are already a premium member' },
        { status: 409 }
      )
    }

    // Payment amount is decided by backend
    const amount = Number(process.env.PREMIUM_PRICE || 9900)

    if (amount !== 9900) {
      throw new Error('Invalid premium price')
    }

    const razorpay = createRazorpayClient()
    const admin = createAdminClient()

    // Create Razorpay test order
    console.log('[Payment] Creating Razorpay order')
    const order = await razorpay.orders.create({
      amount,
      currency: 'INR',
      receipt: randomUUID(),
      notes: {
        product: 'MyHoliday Premium',
        user_id: user.id
      }
    })

    // Save pending payment in Supabase
    console.log('[Payment] Razorpay order created:', order.id)
    console.log('[Payment] Saving to Supabase')
    const { error: paymentError } = await admin
      .from('premium_payments')
      .insert({
        user_id: user.id,
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        status: 'pending'
      })

    if (paymentError) {
      throw paymentError
    }

    return Response.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID
    })

  } catch (error) {
    console.error('[Create Payment Order]', error.message)

    return Response.json(
      { error: 'Unable to create payment order' },
      { status: 500 }
    )
  }
}
