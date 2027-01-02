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
let requests, list, post, remove
beforeEach(()=>{
  requests=[]
  fetchAuthSession.mockResolvedValue({tokens:{accessToken:'mock-access',idToken:'wrong'}})
  list=vi.fn(async()=>Response.json({files:[],nextCursor:null}))
  post=vi.fn(async path => path.endsWith('/complete') ? Response.json({fileId:'id',status:'READY'}) : Response.json({
    fileId:'id',key:'key',uploadUrl:'https://storage.invalid/'+requests.length,
    headers:{'Content-Type':file.type,'If-None-Match':'*',Authorization:'wrong'}
  }))
  remove=vi.fn()
  vi.stubGlobal('fetch',vi.fn((path,options)=>{
    if(options.method==='DELETE') return remove(path,options)
    return options.method==='GET'?list(path,options):post(path,options)
  }))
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
  post.mockResolvedValue({status:401})
  await start()
  await screen.findByText(/session expired/)
  expect(fetchAuthSession).toHaveBeenCalledWith({forceRefresh:true})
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
  post.mockResolvedValueOnce(Response.json({error:'Metadata unavailable'},{status:503}))
  render(<App/>)
  fireEvent.change(await screen.findByLabelText('Choose file'),{target:{files:[item]}})
  await screen.findByText(/Could not prepare/)
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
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
  post.mockResolvedValue({status:403})
  await start()
  await screen.findByText(/API Gateway and Lambda/)
  expect(requests).toHaveLength(0)
})

it.each([503,200])('retries only confirmation after HTTP %i without READY',async status=>{
  await start()
  await vi.waitFor(()=>expect(requests.length).toBe(1))
  post.mockResolvedValueOnce(Response.json({status:'PENDING',fileId:'id'},{status}))
  requests[0].status=200
  requests[0].onload()
  await screen.findByText('Retry confirmation')
  expect(screen.queryByText(/Upload complete/)).toBeNull()
  click('Retry confirmation')
  await screen.findByText(/Upload complete/)
  expect(requests).toHaveLength(1)
  expect(post).toHaveBeenCalledTimes(3)
  for(const [path,options] of post.mock.calls.slice(1)){
    expect(path).toBe('https://example.invalid/files/id/complete')
    expect(options.method).toBe('POST')
    expect(options.headers.Authorization).toBe('Bearer mock-access')
    expect(options.body).toBeUndefined()
  }
})
it('refreshes a rejected confirmation without repeating PUT',async()=>{
  await start()
  await vi.waitFor(()=>expect(requests.length).toBe(1))
  post.mockResolvedValueOnce({status:401})
  requests[0].status=204
  requests[0].onload()
  await screen.findByText(/Upload complete/)
  expect(fetchAuthSession).toHaveBeenCalledWith({forceRefresh:true})
  expect(requests).toHaveLength(1)
})

const page=(names=[],nextCursor=null)=>Response.json({nextCursor,files:names.map(name=>({
  fileId:name,fileName:name,size:2048,contentType:'text/plain',
  createdAt:'2026-01-01T01:00:00Z',completedAt:'2026-01-02T01:00:00Z'
}))})
it('lists with access only, continues an empty page, appends and retries errors',async()=>{
  list.mockResolvedValueOnce(page([],'first')).mockResolvedValueOnce(page(['first.txt'],'second'))
    .mockResolvedValueOnce({status:503}).mockResolvedValueOnce(page(['second.txt']))
  render(<App/>)
  await screen.findByText('Load more')
  expect(list).toHaveBeenCalledWith('https://example.invalid/files',expect.objectContaining({
    method:'GET',headers:{Authorization:'Bearer mock-access'},credentials:'omit'
  }))
  click('Load more')
  await screen.findByText('first.txt')
  expect(list.mock.calls[1][0]).toBe('https://example.invalid/files?cursor=first')
  click('Load more')
  await screen.findByText('Retry loading files')
  click('Retry loading files')
  await screen.findByText('second.txt')
  expect(screen.getByText('first.txt')).toBeTruthy()
  expect(screen.queryByText('Load more')).toBeNull()
  expect(list.mock.calls[3][0]).toBe('https://example.invalid/files?cursor=second')
})
it('refreshes only after confirmation and ignores an older response',async()=>{
  let finish
  list.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    .mockResolvedValueOnce(page(['current.txt']))
  await start()
  await vi.waitFor(()=>expect(requests).toHaveLength(1))
  expect(screen.getByText('Loading files…')).toBeTruthy()
  expect(list).toHaveBeenCalledOnce()
  requests[0].status=200
  requests[0].onload()
  await screen.findByText('current.txt')
  expect(list.mock.calls[0][1].signal.aborted).toBe(true)
  finish(page(['old.txt']))
  await screen.findByText('Upload complete · 100%')
  expect(screen.queryByText('old.txt')).toBeNull()
})
it('clears files on logout and reloads an empty account after sign-in',async()=>{
  list.mockResolvedValueOnce(page(['private.txt']))
  render(<App/>)
  await screen.findByText('private.txt')
  click('Sign out')
  await screen.findByText('Welcome back')
  expect(screen.queryByText('private.txt')).toBeNull()
  auth.signIn.mockResolvedValueOnce(done)
  fill('Email address','other@example.invalid')
  fill('Password','example')
  click('Sign in')
  await screen.findByText(/No files yet/)
  expect(screen.queryByText('private.txt')).toBeNull()
  expect(list).toHaveBeenCalledTimes(2)
})
const downloadUrl='https://cloudvault-media-v1.s3.ap-south-1.amazonaws.com/users/mock/document'
it('refreshes the download request and hands the response directly to the browser',async()=>{
  const navigate=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  try {
    list.mockResolvedValueOnce(page(['notes.txt']))
      .mockResolvedValueOnce({status:401})
      .mockResolvedValueOnce(Response.json({downloadUrl,expiresIn:120}))
    render(<App/>)
    await screen.findByText('notes.txt')
    click('Download notes.txt')
    await vi.waitFor(()=>expect(navigate).toHaveBeenCalledOnce())
    expect(fetchAuthSession).toHaveBeenCalledWith({forceRefresh:true})
    expect(fetch).toHaveBeenCalledTimes(3)
    for(const [path,options] of fetch.mock.calls.slice(1)){
      expect(path).toBe('https://example.invalid/files/notes.txt/download')
      expect(options).toMatchObject({method:'GET',credentials:'omit',cache:'no-store',
        headers:{Authorization:'Bearer mock-access'}})
    }
    const link=navigate.mock.contexts[0]
    expect(link.href).toBe(downloadUrl)
    expect(link.referrerPolicy).toBe('no-referrer')
    expect(link.hasAttribute('download')).toBe(true)
    expect(document.querySelector('a[href]')).toBeNull()
    expect(JSON.stringify(sessionStorage)).not.toContain(downloadUrl)
    expect(JSON.stringify(localStorage)).not.toContain(downloadUrl)
  } finally {navigate.mockRestore()}
})
it('keeps loading and retry state local to one row and rejects foreign links',async()=>{
  let resolve
  const navigate=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  try {
    list.mockResolvedValueOnce(page(['one.txt','two.txt']))
      .mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
      .mockResolvedValueOnce(Response.json({downloadUrl:'https://other.invalid/file'}))
    render(<App/>)
    await screen.findByText('one.txt')
    click('Download one.txt')
    await vi.waitFor(()=>expect(resolve).toBeDefined())
    expect(screen.getByRole('button',{name:'Preparing… one.txt'}).disabled).toBe(true)
    expect(screen.getByRole('button',{name:'Download two.txt'}).disabled).toBe(false)
    resolve({status:404})
    await screen.findByText('Link unavailable.')
    click('Retry download one.txt')
    await screen.findByText('Link unavailable.')
    expect(navigate).not.toHaveBeenCalled()
    expect(list).toHaveBeenCalledTimes(3)
  } finally {navigate.mockRestore()}
})
it('cancels an outstanding download on logout',async()=>{
  let resolve
  const navigate=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{})
  try {
    list.mockResolvedValueOnce(page(['private.txt']))
      .mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
    render(<App/>)
    await screen.findByText('private.txt')
    click('Download private.txt')
    await vi.waitFor(()=>expect(resolve).toBeDefined())
    click('Sign out')
    await screen.findByText('Welcome back')
    expect(list.mock.calls[1][1].signal.aborted).toBe(true)
    resolve(Response.json({downloadUrl,expiresIn:120}))
    await new Promise(done=>setTimeout(done,0))
    expect(navigate).not.toHaveBeenCalled()
  } finally {navigate.mockRestore()}
})

// jsdom lacks the native modal methods. Exercise the real dialog controls.
async function deletionScreen(){
  list.mockResolvedValueOnce(page(['notes.txt','other.txt']))
  render(<App/>)
  await screen.findByText('notes.txt')
  for(const dialog of document.querySelectorAll('dialog')){
    dialog.showModal=()=>{dialog.open=true}
    dialog.close=()=>{dialog.open=false}
  }
}
it('requires confirmation, permits cancel, blocks duplicate clicks and refreshes after success',async()=>{
  let finish
  remove.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  await deletionScreen()
  click('Delete notes.txt')
  expect(screen.getByRole('dialog').textContent).toContain('notes.txt')
  click('Cancel')
  expect(remove).not.toHaveBeenCalled()
  click('Delete notes.txt')
  const confirm=screen.getByRole('button',{name:'Delete file'})
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  await vi.waitFor(()=>expect(remove).toHaveBeenCalledOnce())
  expect(remove).toHaveBeenCalledWith('https://example.invalid/files/notes.txt',expect.objectContaining({
    method:'DELETE',credentials:'omit',headers:{Authorization:'Bearer mock-access'}
  }))
  expect(screen.getByRole('button',{name:'Deleting… notes.txt'}).disabled).toBe(true)
  expect(screen.getByRole('button',{name:'Delete other.txt'}).disabled).toBe(false)
  expect(list).toHaveBeenCalledOnce()
  finish(Response.json({deleted:true,fileId:'notes.txt'}))
  await screen.findByText(/No files yet/)
  expect(list).toHaveBeenCalledTimes(2)
  expect(screen.queryByText('notes.txt')).toBeNull()
})
it('retains the row and requires renewed confirmation after expiry and cleanup errors',async()=>{
  await deletionScreen()
  remove.mockResolvedValueOnce(Response.json({retryAfterSeconds:32},{status:409}))
    .mockResolvedValueOnce(Response.json({code:'CLEANUP_PENDING'},{status:503}))
    .mockResolvedValueOnce(Response.json({deleted:true,fileId:'notes.txt'}))
  click('Delete notes.txt')
  click('Delete file')
  await screen.findByText(/Retry in 32 seconds/)
  click('Retry delete notes.txt')
  expect(remove).toHaveBeenCalledOnce()
  click('Delete file')
  await screen.findByText(/Retry to remove the file record/)
  expect(list).toHaveBeenCalledOnce()
  click('Retry delete notes.txt')
  click('Delete file')
  await screen.findByText(/No files yet/)
  expect(remove).toHaveBeenCalledTimes(3)
})
