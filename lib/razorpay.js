import 'server-only'
import Razorpay from 'razorpay'

export function createRazorpayClient() {
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET

  if (!keyId || !keySecret) {
    throw new Error('Razorpay credentials are missing')
  }

  if (!keyId.startsWith('rzp_test_')) {
    throw new Error('Only Razorpay Test Mode is allowed')
  }

  return new Razorpay({
    key_id: keyId,
    key_secret: keySecret
  })
}