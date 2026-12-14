import { createSupabaseServerClient } from '@/lib/supabase/server'

export async function GET() {
  try {
    const supabase = await createSupabaseServerClient()

    const {
      data: { user },
      error: authError
    } = await supabase.auth.getUser()

    if (authError || !user) {
      return Response.json(
        { error: 'Unauthorized' },
        { status: 401 }
      )
    }

    const { data, error } = await supabase
      .from('premium_memberships')
      .select('plan, activated_at')
      .eq('user_id', user.id)
      .maybeSingle()

    if (error) {
      throw error
    }

    return Response.json({
      plan: data?.plan || 'free',
      isPremium: data?.plan === 'premium',
      activatedAt: data?.activated_at || null
    }, {
      headers: { 'Cache-Control': 'no-store' }
    })

  } catch (error) {
    console.error('[Premium Status Error]', error.message)

    return Response.json(
      { error: 'Unable to check membership' },
      { status: 500 }
    )
  }
}