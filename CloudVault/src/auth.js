import { Amplify } from 'aws-amplify'
import { signInWithRedirect, signOut, fetchAuthSession } from 'aws-amplify/auth'
import { Hub } from 'aws-amplify/utils'

const env = import.meta.env
export const api = env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '')
const domain = env.VITE_COGNITO_DOMAIN?.trim().replace(/^https:\/\//,'').replace(/\/+$/, '')
const userPoolId = env.VITE_COGNITO_USER_POOL_ID
const userPoolClientId = env.VITE_COGNITO_CLIENT_ID
const login = env.VITE_REDIRECT_SIGN_IN
const logout = env.VITE_REDIRECT_SIGN_OUT
export let ready = Boolean(userPoolId && userPoolClientId && domain && api?.startsWith('https://') && login && logout)
let failed = new URLSearchParams(location.search).has('error')
if (ready) {
  Hub.listen('auth', ({payload}) => {
    if (payload.event === 'signInWithRedirect_failure') failed = true
  })
  try {
    Amplify.configure({ Auth: { Cognito: {
      userPoolId, userPoolClientId,
      loginWith: { oauth: {
        domain, scopes:['openid','email'], responseType:'code',
        redirectSignIn:[login], redirectSignOut:[logout]
      }}
    }}})
  } catch { ready = false }
}
export const loginFailed = () => failed
export const enter = () => signInWithRedirect()
export const leave = () => signOut()
export async function access(forceRefresh = false) {
  try {
    const session = await fetchAuthSession({forceRefresh})
    return session.tokens?.accessToken?.toString()
  } catch { return undefined }
}
