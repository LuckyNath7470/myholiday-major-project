
import { Suspense } from 'react'
import { redirect } from 'next/navigation'
import ItineraryPlanner from './ItineraryPlanner'
import PremiumUpgradeModal from '@/components/sections/PremiumUpgradeModal'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export default async function ItineraryPage() {

  const supabase = await createSupabaseServerClient()

  const {
    data: { user },
    error: authError
  } = await supabase.auth.getUser()

  if (authError || !user) {
    redirect('/auth/login')
  }

  const { data: membership, error } = await supabase
    .from('premium_memberships')
    .select('plan')
    .eq('user_id', user.id)
    .maybeSingle()

  if (error) {
    throw new Error('Unable to verify premium membership')
  }

  if (membership?.plan !== 'premium') {
    return <PremiumUpgradeModal />
  }

  return (
    <div className="flex-1 w-full flex flex-col overflow-hidden">

      <Suspense fallback={
        <div className="flex-1 w-full flex items-center justify-center bg-warmwhite">
          <div className="text-center">
            <div className="w-8 h-8 border-2 border-amber border-t-transparent rounded-full animate-spin mx-auto mb-3" />

            <p className="text-sm font-body text-secondary">
              Loading your planner...
            </p>
          </div>
        </div>
      }>

        <ItineraryPlanner />

      </Suspense>

    </div>
  )
}
