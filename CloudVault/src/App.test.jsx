import {afterEach,beforeEach,it,expect,vi} from 'vitest'
import {render,screen,fireEvent,cleanup} from '@testing-library/react'
import {fetchAuthSession} from 'aws-amplify/auth'
import {validate} from './upload'
import App from './App'

import * as auth from 'aws-amplify/auth'
import {cognitoUserPoolsTokenProvider as provider, refreshAuthTokens} from 'aws-amplify/auth/cognito'
import {sessionStore} from './auth'

vi.mock('aws-amplify/auth/cognito', async original => ({...await original(), refreshAuthTokens:vi.fn()}))
vi.mock('aws-amplify/auth',()=>({
  fetchAuthSession:vi.fn(),signOut:vi.fn(),signIn:vi.fn(),confirmSignIn:vi.fn(),
  signUp:vi.fn(),confirmSignUp:vi.fn(),resendSignUpCode:vi.fn(),
  resetPassword:vi.fn(),confirmResetPassword:vi.fn(),decodeJWT:vi.fn(()=>({}))
}))
vi.hoisted(()=>{
  vi.stubEnv('VITE_COGNITO_USER_POOL_ID','ap-south-1_test')
  vi.stubEnv('VITE_COGNITO_CLIENT_ID','testclient')
  vi.stubEnv('VITE_API_BASE_URL','https://example.invalid')
})
const file = new File(['hello'],'hello.txt',{type:'text/plain'})
let requests
beforeEach(()=>{
  requests=[]
  fetchAuthSession.mockResolvedValue({tokens:{accessToken:'mock-access',idToken:'wrong'}})
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({
    fileId:'id',key:'key',uploadUrl:'https://storage.invalid/'+requests.length,
    headers:{'Content-Type':file.type,'If-None-Match':'*',Authorization:'wrong'}
  })))
  vi.stubGlobal('XMLHttpRequest',class {
    upload={}
    headers={}
    open(method,url){Object.assign(this,{method,url})}
    setRequestHeader(name,value){this.headers[name]=value}
    send(body){this.body=body; requests.push(this)}
  })
})
afterEach(()=>{cleanup(); sessionStorage.clear(); vi.clearAllMocks(); vi.unstubAllGlobals()})
it.each([['text/html',1],['text/plain',0],['image/jpeg',5242881]])('rejects %s at %i bytes',(type,size)=>{
  expect(validate({type,size})).toBeTruthy()
})
it('accepts both limits',()=>{
  expect(validate({type:'application/pdf',size:1})).toBeUndefined()
  expect(validate({type:'image/png',size:5242880})).toBeUndefined()
})
async function start(){
  render(<App/>)
  fireEvent.change(await screen.findByLabelText('Choose file'),{target:{files:[file]}})
}
it('keeps guests out',async()=>{
  fetchAuthSession.mockResolvedValue({})
  render(<App/>)
  await screen.findByText('Welcome back')
  expect(screen.queryByLabelText('Choose file')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})
it('renews once and exits after repeated 401',async()=>{
  fetch.mockResolvedValue({status:401})
  await start()
  await screen.findByText(/session expired/)
  expect(fetchAuthSession).toHaveBeenLastCalledWith({forceRefresh:true})
  expect(requests).toHaveLength(0)
})
it('uses only access token for POST and waits for PUT confirmation',async()=>{
  await start()
  await vi.waitFor(()=>expect(requests.length).toBe(1))
  expect(fetch).toHaveBeenCalledWith('https://example.invalid/upload-url',expect.objectContaining({
    method:'POST',body:JSON.stringify({fileName:file.name,contentType:file.type,size:5}),
    headers:{Authorization:'Bearer mock-access','Content-Type':'application/json'}
  }))
  const put=requests[0]
  expect(put).toMatchObject({method:'PUT',body:file})
  expect(put.headers).toEqual({'Content-Type':file.type,'If-None-Match':'*'})
  put.upload.onprogress({loaded:5})
  await screen.findByText(/99%/)
  expect(screen.queryByText(/Upload complete/)).toBeNull()
  put.status=204
  put.onload()
  await screen.findByText(/Upload complete/)
})
it('preserves Unicode filenames and stops before S3 if metadata creation fails',async()=>{
  const item = new File(['abc'],'Résumé 2026.pdf',{type:'application/pdf'})
  fetch.mockResolvedValueOnce(Response.json({error:'Metadata unavailable'},{status:503}))
  render(<App/>)
  fireEvent.change(await screen.findByLabelText('Choose file'),{target:{files:[item]}})
  await screen.findByText(/Could not prepare/)
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
    fileName:item.name, contentType:item.type, size:item.size
  })
  expect(requests).toHaveLength(0)
  expect(screen.queryByText(/Upload complete/)).toBeNull()
})
it('handles expired links, fresh retry and network errors',async()=>{
  await start()
  await vi.waitFor(()=>expect(requests.length).toBe(1))
  requests[0].status=403
  requests[0].onload()
  await screen.findByText(/Link expired/)
  fireEvent.click(screen.getByText('Retry upload'))
  await vi.waitFor(()=>expect(requests.length).toBe(2))
  expect(requests[1].url).not.toBe(requests[0].url)
  requests[1].onerror()
  await screen.findByText(/CORS/)
  expect(screen.queryByText(/Upload complete/)).toBeNull()
})

const username = 'test@example.invalid'
const fill = (label,value) => fireEvent.change(screen.getByLabelText(label),{target:{value}})
const click = name => fireEvent.click(screen.getByRole('button',{name}))
const done = {isSignedIn:true,nextStep:{signInStep:'DONE'}}
async function guest(){
  fetchAuthSession.mockResolvedValueOnce({})
  render(<App/>)
  await screen.findByText('Welcome back')
  fill('Email address',username)
}
it('registers an email, resends and verifies before sign-in',async()=>{
  auth.signUp.mockResolvedValue({isSignUpComplete:false})
  auth.confirmSignUp.mockRejectedValueOnce({name:'CodeMismatchException'}).mockResolvedValue({isSignUpComplete:true})
  await guest()
  click('Create account')
  fill('Password','example')
  click('Create account')
  await screen.findByText('Verify your email')
  expect(auth.signUp).toHaveBeenCalledWith({username,password:'example',options:{userAttributes:{email:username}}})
  click('Resend code')
  await screen.findByText(/New confirmation/)
  expect(auth.resendSignUpCode).toHaveBeenCalledWith({username})
  fill('Verification code','123456')
  click('Verify email')
  await screen.findByText(/Incorrect code/)
  expect(screen.getByLabelText('Verification code').value).toBe('')
  fill('Verification code','654321')
  click('Verify email')
  await screen.findByText(/Email verified/)
  expect(auth.confirmSignUp).toHaveBeenLastCalledWith({username,confirmationCode:'654321'})
})
it('sends unconfirmed accounts to verification',async()=>{
  auth.signIn.mockResolvedValue({nextStep:{signInStep:'CONFIRM_SIGN_UP'}})
  await guest()
  fill('Password','example')
  click('Sign in')
  await screen.findByText('Verify your email')
  expect(screen.queryByLabelText('Choose file')).toBeNull()
})
it('handles required password and MFA in sequence, then signs out',async()=>{
  auth.signIn.mockResolvedValue({nextStep:{signInStep:'CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED',missingAttributes:['name']}})
  auth.confirmSignIn.mockResolvedValueOnce({nextStep:{signInStep:'CONTINUE_SIGN_IN_WITH_MFA_SELECTION',allowedMFATypes:['SMS','TOTP']}})
    .mockResolvedValueOnce({nextStep:{signInStep:'CONFIRM_SIGN_IN_WITH_TOTP_CODE'}}).mockResolvedValue(done)
  await guest()
  fill('Password','temporary')
  click('Sign in')
  await screen.findByLabelText('New password')
  expect(auth.signIn).toHaveBeenCalledWith({username,password:'temporary',options:{authFlowType:'USER_SRP_AUTH'}})
  fill('New password','replacement')
  fill('name','Test')
  click('Continue')
  await screen.findByLabelText('Verification method')
  expect(auth.confirmSignIn).toHaveBeenCalledWith({challengeResponse:'replacement',options:{userAttributes:{name:'Test'}}})
  fill('Verification method','TOTP')
  click('Continue')
  await screen.findByLabelText('Verification code')
  fill('Verification code','123456')
  click('Continue')
  await screen.findByLabelText('Choose file')
  click('Sign out')
  await screen.findByText('Welcome back')
  expect(auth.signOut).toHaveBeenCalledOnce()
})
it('resets a forgotten password through Cognito',async()=>{
  auth.resetPassword.mockResolvedValue({nextStep:{resetPasswordStep:'CONFIRM_RESET_PASSWORD_WITH_CODE'}})
  await guest()
  click('Forgot password?')
  click('Send reset code')
  await screen.findByLabelText('Verification code')
  fill('Verification code','123456')
  fill('New password','replacement')
  click('Save password')
  await screen.findByText(/Password updated/)
  expect(auth.confirmResetPassword).toHaveBeenCalledWith({username,newPassword:'replacement',confirmationCode:'123456'})
})
it('keeps access in memory and refreshes after reload',async()=>{
  const store = provider.authTokenStore
  const tokens = {username,idToken:'mock-id',accessToken:'mock-bearer',refreshToken:'mock-refresh',clockDrift:0}
  await store.storeTokens(tokens)
  expect(JSON.stringify(sessionStorage)).not.toContain('mock-bearer')
  expect(JSON.stringify(localStorage)).not.toContain('mock-bearer')
  const saved = {...sessionStorage}
  await sessionStore.clear()
  Object.assign(sessionStorage,saved)
  refreshAuthTokens.mockResolvedValue(tokens)
  render(<App/>)
  await screen.findByLabelText('Choose file')
  expect(refreshAuthTokens).toHaveBeenCalledOnce()
  click('Sign out')
  await screen.findByText('Welcome back')
  expect(sessionStorage.length).toBe(0)
})
it('stops before PUT on scope denial',async()=>{
  fetch.mockResolvedValue({status:403})
  await start()
  await screen.findByText(/API Gateway and Lambda/)
  expect(requests).toHaveLength(0)
})
