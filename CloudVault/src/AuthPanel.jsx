import { useState } from 'react'
import { signIn, signUp, confirmSignUp, resendSignUpCode, resetPassword,
  confirmResetPassword, confirmSignIn } from 'aws-amplify/auth'
import { ready, access } from './auth'

const screens = {
  login: ['Welcome back', 'Sign in'],
  register: ['Create your vault', 'Create account'],
  verify: ['Verify your email', 'Verify email'],
  forgot: ['Forgot password?', 'Send reset code'],
  reset: ['Reset your password', 'Save password'],
  challenge: ['Complete sign-in', 'Continue'],
}
const prompts = {
  CONFIRM_SIGN_IN_WITH_SMS_CODE: 'Enter the code from your text message.',
  CONFIRM_SIGN_IN_WITH_EMAIL_CODE: 'Enter the code sent to your email.',
  CONFIRM_SIGN_IN_WITH_TOTP_CODE: 'Enter the code from your authenticator.',
  CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED: 'Choose a new password to replace your temporary password.',
  CONFIRM_SIGN_IN_WITH_PASSWORD: 'Enter your password to continue.',
  CONTINUE_SIGN_IN_WITH_MFA_SELECTION: 'Choose a verification method.',
  CONTINUE_SIGN_IN_WITH_MFA_SETUP_SELECTION: 'Choose a method to set up.',
  CONTINUE_SIGN_IN_WITH_EMAIL_SETUP: 'Enter an email address for verification.',
  CONTINUE_SIGN_IN_WITH_TOTP_SETUP: 'Add this setup key to your authenticator and enter the generated code.',
}
const errors = {
  NotAuthorizedException: 'Check your credentials or restart sign-in if your challenge expired.',
  UserNotFoundException: 'Check your email and password or create an account.',
  UsernameExistsException: 'Email already registered. Sign in or reset your password.',
  InvalidPasswordException: 'Use a longer password with upper and lower case, numbers and symbols.',
  PasswordHistoryPolicyViolationException: 'Choose a password you have not used before.',
  CodeMismatchException: 'Incorrect code. Enter the latest code and try again.',
  ExpiredCodeException: 'Code expired. Request a fresh code or restart sign-in.',
  LimitExceededException: 'Too many attempts. Wait a few minutes and try again.',
  TooManyRequestsException: 'Please wait a few minutes before trying again.',
  InvalidParameterException: 'Check the email, password requirements and account recovery settings.',
  CodeDeliveryFailureException: 'Code delivery failed. Check your address and try again.',
  NetworkError: 'Check your connection and try again.',
}

export default function AuthPanel({onSuccess, onChange}) {
  const [page, setPage] = useState('login')
  const [email, setEmail] = useState('')
  const [step, setStep] = useState({})
  const [notice, inform] = useState('')
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [title, action] = screens[page]
  const challenge = step.signInStep
  const choices = step.allowedMFATypes
  const editable = ['login','register','forgot'].includes(page)
  const newPassword = challenge === 'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED'
  const currentPassword = challenge === 'CONFIRM_SIGN_IN_WITH_PASSWORD'
  const emailSetup = challenge === 'CONTINUE_SIGN_IN_WITH_EMAIL_SETUP'

  function go(next, message = '', details = {}) {
    onChange()
    setPage(next)
    setStep(details)
    inform(message)
    warn('')
  }

  async function recover(username) {
    const {nextStep} = await resetPassword({username})
    if (nextStep.resetPasswordStep === 'CONFIRM_RESET_PASSWORD_WITH_CODE')
      go('reset', 'Enter the recovery code and a new password.')
    else go('login', 'Recovery complete. Sign in again.')
  }

  async function advance({isSignedIn, nextStep}, username) {
    const name = nextStep.signInStep
    if (name === 'DONE' && isSignedIn && await access()) return onSuccess()
    if (name === 'CONFIRM_SIGN_UP') return go('verify', 'Enter your confirmation code or request a new one.')
    if (name === 'RESET_PASSWORD') return recover(username)
    if (prompts[name]) return go('challenge', prompts[name], nextStep)
    go('login')
    warn('Sign-in could not finish. Restart or ask your administrator to check the sign-in method.')
  }

  async function resend() {
    wait(true)
    warn('')
    try {
      if (page === 'verify') {
        await resendSignUpCode({username:email.trim()})
        inform('New confirmation code sent.')
      } else await recover(email.trim())
    } catch (e) {
      warn(errors[e.name] || 'Unable to resend. Wait a minute and try again.')
    } finally { wait(false) }
  }

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const form = event.currentTarget
    const data = new FormData(form)
    const username = email.trim()
    const password = data.get('password')
    const confirmationCode = data.get('code')?.trim()
    form.querySelectorAll('input[type=password],input[name=code]').forEach(input => { input.value = '' })
    wait(true)
    warn('')
    onChange()
    try {
      if (page === 'register') {
        const result = await signUp({username, password, options:{userAttributes:{email:username}}})
        if (result.isSignUpComplete) go('login', 'Account created. Sign in to continue.')
        else go('verify', 'Enter the confirmation code sent by Cognito.')
      } else if (page === 'verify') {
          const result = await confirmSignUp({username, confirmationCode})
          if (result.isSignUpComplete) go('login', 'Email verified. Sign in to continue.')
          else warn('Verification incomplete. Request a new code.')
      } else if (page === 'forgot') {
        await recover(username)
      } else if (page === 'reset') {
        await confirmResetPassword({username, confirmationCode, newPassword:password})
        go('login', 'Password updated. Sign in with your new password.')
      } else if (page === 'challenge') {
        const options = newPassword ? {userAttributes:Object.fromEntries(
          (step.missingAttributes || []).map(key => [key, data.get('attr-' + key)]))} : undefined
        const challengeResponse = password ?? confirmationCode ?? data.get('response')
        await advance(await confirmSignIn({challengeResponse, options}), username)
      } else {
        await advance(await signIn({username, password, options:{authFlowType:'USER_SRP_AUTH'}}), username)
      }
    } catch (e) {
      if (e.name === 'UserNotConfirmedException') go('verify', 'Enter your code or request a new one.')
      else if (e.name === 'PasswordResetRequiredException') go('forgot', 'Request a code to reset your password.')
      else warn(errors[e.name] || 'Could not complete this step. Try again or check your Cognito app settings.')
    } finally { wait(false) }
  }

  if (!ready) return <p role="alert">Set the pool ID, client ID and HTTPS API base URL in .env.local and restart Vite.</p>
  return <div className="auth-card">
    <h1>{title}</h1>
    <p role="status">{notice || (page === 'login' ? 'Access your private cloud storage.' : 'Use your email address to continue.')}</p>
    {!editable && <p className="break-all">{email}</p>}
    <form key={challenge || page} onSubmit={submit}>
      <fieldset disabled={busy} className="grid gap-4 text-left">
        {editable && <label>Email address<input required type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)}/></label>}
        {step.totpSetupDetails && <code className="break-all">{step.totpSetupDetails.sharedSecret}</code>}
        {choices ? <label>Verification method<select name="response" required>
          {choices.map(choice => <option key={choice}>{choice}</option>)}
        </select></label> : emailSetup ? <label>Verification email<input type="email" name="response" required/></label> :
          (['verify','reset'].includes(page) || (challenge && !newPassword && !currentPassword)) &&
          <label>Verification code<input required name="code" autoComplete="one-time-code"/></label>}
        {(newPassword || currentPassword || ['login','register','reset'].includes(page)) &&
          <label>{newPassword || page === 'reset' ? 'New password' : 'Password'}
            <input required type="password" name="password" autoComplete={page === 'login' || currentPassword ? 'current-password' : 'new-password'}/>
          </label>}
        {step.missingAttributes?.map(key => <label key={key}>{key}<input required name={'attr-' + key}/></label>)}
        {error && <div role="alert" className="text-rose-700">{error}</div>}
        <button className="primary justify-center">{busy ? 'Please wait…' : action}</button>
        {['verify','reset'].includes(page) && <button type="button" onClick={resend}>Resend code</button>}
        {page === 'login' ? <div className="flex flex-wrap justify-between gap-3">
          <button type="button" onClick={() => go('forgot')}>Forgot password?</button>
          <button type="button" onClick={() => go('register')}>Create account</button>
        </div> : <button type="button" onClick={() => go('login')}>Back to sign in</button>}
      </fieldset>
    </form>
  </div>
}

