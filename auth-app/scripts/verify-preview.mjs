import { pathToFileURL } from 'node:url';

// Known existing projects: never use them for this staging release.
const prohibited = new Set([
  'yxrspvibmnfgnytijedd', // Hyperfya Auth (live)
  'lgjrafyujlzifbruvshl', // Ingestion Engine
  'ijwcwqoyvcldfkvbvjqg', // Ingestion Engine RLS test
  'wmlesudovmemtommsbef', // WoodMarket AI
]);
export function verifyPreview(env) {
  const ref = env.HYPERFYA_APPROVED_PREVIEW_PROJECT_REF ?? '';
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
  if (!/^[a-z]{20}$/.test(ref) || prohibited.has(ref)) throw Error('Approved isolated preview project reference missing or prohibited.');
  if (url !== `https://${ref}.supabase.co`) throw Error('Preview URL does not match approved project reference.');
  if (!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key) || /placeholder|example|dummy/i.test(key)) throw Error('A non-placeholder preview publishable key is required.');
  return true;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { verifyPreview(process.env); console.log('Preview configuration preflight passed.'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
