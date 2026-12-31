import { Amplify } from 'aws-amplify'
import { signOut, fetchAuthSession } from 'aws-amplify/auth'
import { cognitoUserPoolsTokenProvider as provider, refreshAuthTokens,
  createKeysForAuthStorage, AUTH_KEY_PREFIX } from 'aws-amplify/auth/cognito'
import { decodeJWT } from 'aws-amplify/auth'

const env = import.meta.env
export const api = env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '')
const userPoolId = env.VITE_COGNITO_USER_POOL_ID
const userPoolClientId = env.VITE_COGNITO_CLIENT_ID
const authConfig = { Cognito: { userPoolId, userPoolClientId } }
export let ready = Boolean(userPoolId && userPoolClientId && api?.startsWith('https://'))

// Keep bearer credentials in memory. Allow only reload metadata in this tab.
const memory = new Map()
const prefix = 'cloudvault.' + userPoolClientId + '.'
const storage = key => /\.(LastAuthUser|idToken|refreshToken|deviceKey|deviceGroupKey|randomPasswordKey)$/.test(key)
export const sessionStore = {
  async getItem(key) {
    return storage(key) ? sessionStorage.getItem(prefix + key) : memory.get(key) ?? null
  },
  async setItem(key, value) {
    if (storage(key)) sessionStorage.setItem(prefix + key, value)
    else memory.set(key, value)
  },
  async removeItem(key) {
    memory.delete(key)
    sessionStorage.removeItem(prefix + key)
  },
  async clear() {
    memory.clear()
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key)
    }
  }
}

if (ready) {
  try {
    Amplify.configure({Auth: authConfig})
    provider.setKeyValueStorage(sessionStore)
  } catch { ready = false }
}

// Amplify's standard loadTokens requires an access token. On a page reload
// use its Cognito refresh helper before returning to normal fetchAuthSession.
export async function restore() {
  try {
    const store = provider.authTokenStore
    const username = await store.getLastAuthUser()
    const keys = createKeysForAuthStorage(AUTH_KEY_PREFIX, userPoolClientId + '.' + username)
    const refreshToken = await sessionStore.getItem(keys.refreshToken)
    const id = await sessionStore.getItem(keys.idToken)
    if (refreshToken && id && !memory.has(keys.accessToken)) {
      const deviceMetadata = await store.getDeviceMetadata(username)
      const tokens = await refreshAuthTokens({authConfig, username,
        tokens: {refreshToken, idToken:decodeJWT(id), deviceMetadata}})
      await store.storeTokens({...tokens, deviceMetadata})
    }
  } catch { return false }
  return Boolean(await access())
}

export async function leave() {
  await signOut()
  await sessionStore.clear()
}

export async function access(forceRefresh = false) {
  try {
    const session = await fetchAuthSession({forceRefresh})
    return session.tokens?.accessToken?.toString()
  } catch { return undefined }
}

