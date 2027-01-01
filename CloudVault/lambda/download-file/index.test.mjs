// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {DynamoDBClient,GetItemCommand} from '@aws-sdk/client-dynamodb'
import {GetObjectCommand} from '@aws-sdk/client-s3'
import {getSignedUrl} from '@aws-sdk/s3-request-presigner'
import {handler} from './index.mjs'

vi.mock('@aws-sdk/s3-request-presigner',()=>({getSignedUrl:vi.fn()}))
const sub='17a402c3-568c-c8d0-4370-314370ce04da'
const fileId='835f5288-3421-421a-af00-d4a32ae698ac'
const key='users/'+sub+'/'+fileId
const name="Résumé (東京) '🌍'.pdf"
const item={userId:{S:sub},fileId:{S:fileId},status:{S:'READY'},s3Key:{S:key},fileName:{S:name}}
const invoke=(patch={},id=fileId)=>handler({
  version:'2.0',requestContext:{http:{method:'GET'},authorizer:{jwt:{claims:{
    sub,token_use:'access',scope:'aws.cognito.signin.user.admin',...patch
  }}}},pathParameters:{fileId:id},queryStringParameters:{userId:'other',s3Key:'foreign'},
  body:JSON.stringify({userId:'other',key:'foreign'})
})
let send
beforeEach(()=>{
  vi.stubEnv('FILES_TABLE_NAME','TestFiles')
  send=vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({Item:item})
  getSignedUrl.mockResolvedValue('mock-link')
})
afterEach(()=>{vi.restoreAllMocks();vi.clearAllMocks();vi.unstubAllEnvs()})

it.each(['openid','email aws.cognito.signin.user.admin'])('signs the exact owned object for %s',async scope=>{
  const response=await invoke({scope})
  expect(response.statusCode).toBe(200)
  expect(response.headers['Cache-Control']).toBe('no-store')
  expect(JSON.parse(response.body)).toEqual({downloadUrl:'mock-link',expiresIn:120})
  const [read]=send.mock.calls[0]
  expect(read).toBeInstanceOf(GetItemCommand)
  expect(read.input).toEqual({TableName:'TestFiles',Key:{userId:{S:sub},fileId:{S:fileId}},ConsistentRead:true})
  const [,command,options]=getSignedUrl.mock.calls[0]
  expect(command).toBeInstanceOf(GetObjectCommand)
  expect(options).toEqual({expiresIn:120})
  expect(command.input).toMatchObject({Bucket:'cloudvault-media-v1',Key:key,
    ResponseContentType:'application/octet-stream',ResponseCacheControl:'private, no-store'})
  const disposition=command.input.ResponseContentDisposition
  expect(disposition).toMatch(/^attachment; filename="[a-zA-Z0-9 ._-]+"; filename\*=UTF-8''[a-zA-Z0-9%._-]+$/)
  expect(decodeURIComponent(disposition.split("UTF-8''")[1])).toBe(name)
})
it('neutralizes path separators, CRLF, quotes and header delimiters',async()=>{
  send.mockResolvedValueOnce({Item:{...item,fileName:{S:'../a\\b";\r\nX-Test: 1\u202e.txt'}}})
  expect((await invoke()).statusCode).toBe(200)
  const header=getSignedUrl.mock.calls[0][1].input.ResponseContentDisposition
  expect(header).not.toMatch(/[\r\n\\/\u202e]|%0[ad]/i)
  expect(header.split(';')).toHaveLength(3)
  expect(header).toContain('%22%3B')
})
it.each([{token_use:'id'},{scope:'openid.extra'},{scope:null},{sub:'bad'},{sub:undefined}])('rejects invalid claims %j',async patch=>{
  expect((await invoke(patch)).statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
  expect(getSignedUrl).not.toHaveBeenCalled()
})
it('rejects absent authorizer claims',async()=>{
  expect((await handler({requestContext:{}})).statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
})
it('validates file UUID independently of the subject',async()=>{
  expect((await invoke({},sub)).statusCode).toBe(400)
  expect(send).not.toHaveBeenCalled()
})
it.each([undefined,{...item,userId:{S:'other'}},{...item,fileId:{S:'other'}},
  {...item,status:{S:'PENDING'}},{...item,s3Key:{S:'foreign'}}])('conceals missing or unauthorized records',async Item=>{
  send.mockResolvedValueOnce({Item})
  const result=await invoke()
  expect(result.statusCode).toBe(404)
  expect(JSON.parse(result.body)).toEqual({error:'File not found'})
  expect(getSignedUrl).not.toHaveBeenCalled()
})
it.each(['database','signer'])('conceals %s failures',async stage=>{
  const mock=stage==='database'?send:getSignedUrl
  mock.mockRejectedValueOnce(new Error('internal details'))
  const result=await invoke()
  expect(result.statusCode).toBe(503)
  expect(JSON.parse(result.body)).toEqual({error:'Download temporarily unavailable'})
})
