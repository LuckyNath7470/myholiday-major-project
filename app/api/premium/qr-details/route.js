
import { createHash } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'

export const runtime = 'nodejs'

export async function POST(request) {
  try {
    const { token } = await request.json()

    if (
      typeof token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(token)
    ) {
      return Response.json(
        { error: 'Invalid QR token' },
        { status: 400 }
      )
    }

    const tokenHash = createHash('sha256')
      .update(token)
      .digest('hex')

    const admin = createAdminClient()

    const { data: order, error } = await admin
      .from('premium_payments')
      .select('order_id, amount, currency, status, qr_expires_at')
      .eq('qr_token_hash', tokenHash)
      .maybeSingle()

    if (error) throw error

    if (!order) {
      return Response.json(
        { error: 'Invalid payment QR' },
        { status: 404 }
      )
    }

    if (order.status === 'paid') {
      return Response.json(
        { error: 'Payment already completed' },
        { status: 409 }
      )
    }

    if (
      order.status !== 'pending' ||
      !order.qr_expires_at ||
      new Date(order.qr_expires_at).getTime() <= Date.now()
    ) {
      return Response.json(
        { error: 'QR expired. Generate a new QR.' },
        { status: 410 }
      )
    }

    return Response.json({
      success: true,
      orderId: order.order_id,
      amount: order.amount,
      currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID,
      expiresAt: order.qr_expires_at
    }, {
      headers: {
        'Cache-Control': 'no-store'
      }
    })

  } catch (error) {
    console.error('[QR Details]', error.message)

    return Response.json(
      { error: 'Unable to load payment details' },
      { status: 500 }
    )
  }
}
