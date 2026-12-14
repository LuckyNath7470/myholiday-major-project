
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import QRCode from 'qrcode'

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

    // Check premium membership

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
        { error: 'Already a premium member' },
        { status: 409 }
      )
    }

    // Generate secure temporary QR token

    const token = randomBytes(32).toString('hex')

    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const expiresAt = new Date(
      Date.now() + 10 * 60 * 1000
    ).toISOString()

    // Generate mobile payment URL

    const baseUrl =
      process.env.QR_CHECKOUT_BASE_URL ||
      process.env.NEXT_PUBLIC_SITE_URL ||
      'http://localhost:3000'

    const checkoutUrl = new URL('/premium/pay', baseUrl)

    if (!['http:', 'https:'].includes(checkoutUrl.protocol)) {
      throw new Error('Invalid checkout URL')
    }

    checkoutUrl.hash = token

    // Generate scannable QR image

    const qrCode = await QRCode.toDataURL(
      checkoutUrl.toString(),
      {
        width: 320,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#222222',
          light: '#ffffff'
        }
      }
    )

    // Create Razorpay test order

    const razorpay = createRazorpayClient()
    const admin = createAdminClient()

    const order = await razorpay.orders.create({
      amount: 9900,
      currency: 'INR',
      receipt: randomUUID(),
      notes: {
        product: 'MyHoliday Premium QR',
        user_id: user.id
      }
    })

    // Save pending payment

    const { error: paymentError } = await admin
      .from('premium_payments')
      .insert({
        user_id: user.id,
        order_id: order.id,
        amount: order.amount,
        currency: order.currency,
        status: 'pending',
        qr_token_hash: tokenHash,
        qr_expires_at: expiresAt
      })

    if (paymentError) {
      throw paymentError
    }

    console.log('[QR Payment] QR order created')

    return Response.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      qrCode,
      checkoutUrl: checkoutUrl.toString(),
      expiresAt
    }, {
      headers: {
        'Cache-Control': 'no-store'
      }
    })

  } catch (error) {
    console.error(
      '[QR Payment Error]',
      error.message || 'Order creation failed'
    )

    return Response.json(
      { error: 'Unable to generate payment QR' },
      { status: 500 }
    )
  }
}
