'use server'

import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { getTrustedAuthOrigin } from '@/lib/auth/preview-origin.mjs'
import { createClient } from '@/lib/supabase/server'

function safeNextPath(value: FormDataEntryValue | null) {
  const path = typeof value === 'string' ? value : ''
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\') ? path : '/dashboard'
}

export async function login(formData: FormData) {
  const email = String(formData.get('email') || '').trim().toLowerCase()
  const password = String(formData.get('password') || '')
  const next = safeNextPath(formData.get('next'))
  if (!email || !password) redirect('/login?error=missing')
  const supabase = await createClient()
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) redirect('/login?error=invalid')
  redirect(next)
}

export async function signup(formData: FormData) {
  const email = String(formData.get('email') || '').trim().toLowerCase()
  const password = String(formData.get('password') || '')
  const displayName = String(formData.get('display_name') || '').trim().slice(0, 120)
  const next = safeNextPath(formData.get('next'))
  if (!email || password.length < 12) redirect('/signup?error=invalid&next=' + encodeURIComponent(next))

  const requestHeaders = await headers()
  const authOrigin = getTrustedAuthOrigin(requestHeaders, process.env.NEXT_PUBLIC_SITE_URL)
  if (!authOrigin) redirect('/signup?error=configuration')

  const supabase = await createClient()
  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: new URL('/auth/confirm?next=' + encodeURIComponent(next), authOrigin).toString(),
      data: { display_name: displayName },
    },
  })
  if (error) redirect('/signup?error=signup')
  redirect('/signup?message=check-email')
}

export async function logout() {
  const supabase = await createClient()
  const { data, error } = await supabase.auth.getClaims()
  if (!error && data?.claims?.sub) await supabase.auth.signOut()
  redirect('/login?message=signed-out')
}
