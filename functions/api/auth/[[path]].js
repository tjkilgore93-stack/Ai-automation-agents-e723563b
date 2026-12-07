import { proxyAuthRequest } from '../../_lib/authProxy.mjs'

export async function onRequest(context) {
  return proxyAuthRequest(context)
}
