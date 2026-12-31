import {afterEach,beforeEach,it,expect,vi} from 'vitest'
import {render,screen,fireEvent,cleanup} from '@testing-library/react'
import {fetchAuthSession} from 'aws-amplify/auth'
import {validate} from './upload'
import App from './App'

vi.mock('aws-amplify',()=>({Amplify:{configure:vi.fn()}}))
vi.mock('aws-amplify/utils',()=>({Hub:{listen:vi.fn()}}))
vi.mock('aws-amplify/auth',()=>({fetchAuthSession:vi.fn(),signInWithRedirect:vi.fn(),signOut:vi.fn()}))
vi.hoisted(()=>{
  for(const name of ['COGNITO_USER_POOL_ID','COGNITO_CLIENT_ID','COGNITO_DOMAIN','REDIRECT_SIGN_IN','REDIRECT_SIGN_OUT','API_BASE_URL'])
    vi.stubEnv('VITE_'+name,'https://example.invalid')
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
afterEach(()=>{cleanup(); vi.unstubAllGlobals()})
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
  await screen.findByText('Sign in with Cognito')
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
    method:'POST',body:JSON.stringify({contentType:file.type,size:5}),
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
