'use server'

import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { requireVerifiedUser } from '@/lib/supabase/require-user'

export async function updateProfile(formData: FormData) {
  const displayName = String(formData.get('display_name') || '').trim().slice(0, 120)
  const supabase = await createClient()
  const { userId } = await requireVerifiedUser(supabase)
  const { error } = await supabase.from('profiles').upsert({ id: userId, display_name: displayName }, { onConflict: 'id' })
  if (error) redirect('/dashboard?error=profile')
  redirect('/dashboard?message=saved')
}
