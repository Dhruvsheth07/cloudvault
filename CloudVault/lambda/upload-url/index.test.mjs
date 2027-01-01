// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { handler } from './index.mjs'

vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: vi.fn() }))
const sub = '17a402c3-568c-48d0-8370-314370ce04da'
const claims = {sub, token_use:'access', scope:'aws.cognito.signin.user.admin'}
const file = {fileName:'Résumé.pdf', contentType:'application/pdf', size:5242880}
const url = 'https://storage.invalid/mock'
const invoke = (body = file, identity = claims) => handler({
  requestContext:{authorizer:{jwt:{claims:identity}}}, body:JSON.stringify(body)
})
let send
beforeEach(() => {
  vi.stubEnv('FILES_TABLE_NAME','TestFiles')
  send = vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({})
  getSignedUrl.mockResolvedValue(url)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

it.each(['openid',claims.scope])('reserves a server-owned key for scope %s',async scope => {
  const result = await invoke({...file,userId:'other',fileId:'chosen',s3Key:'other',status:'DONE'}, {...claims,scope})
  expect(result.statusCode).toBe(200)
  const {fileId} = JSON.parse(result.body)
  expect(fileId).toMatch(/^[a-f0-9-]{36}$/)
  const key = 'users/' + sub + '/' + fileId
  expect(JSON.parse(result.body)).toEqual({fileId,key,uploadUrl:url,
    headers:{'Content-Type':file.contentType,'If-None-Match':'*'}})
  const [,put,options] = getSignedUrl.mock.calls[0]
  expect(put.input).toEqual({Bucket:'cloudvault-media-v1',Key:key,
    ContentType:file.contentType,ContentLength:file.size,IfNoneMatch:'*'})
  expect(options).toEqual({expiresIn:120,signableHeaders:new Set(['content-length','content-type','if-none-match'])})
  expect(send).toHaveBeenCalledOnce()
  const [command] = send.mock.calls[0]
  expect(command).toBeInstanceOf(PutItemCommand)
  expect(command.input).toEqual({
    TableName:'TestFiles',
    ConditionExpression:'attribute_not_exists(userId) AND attribute_not_exists(fileId)',
    Item:{
      userId:{S:sub},fileId:{S:fileId},s3Key:{S:key},fileName:{S:file.fileName},
      size:{N:String(file.size)},contentType:{S:file.contentType},status:{S:'PENDING'},
      createdAt:{S:expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/)}
    }
  })
})
it.each([{token_use:'id'},{scope:'email'},{sub:'bad'}, {scope:undefined}])('rejects unauthorized claims %j',async patch=>{
  expect((await invoke(file,{...claims,...patch})).statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
  expect(getSignedUrl).not.toHaveBeenCalled()
})
it.each([
  ...[undefined,123,'  ','.','..','a/b','a\\b','a\n','é'.repeat(128)].map(fileName=>({fileName})),
  {contentType:'text/html'},{size:0},{size:1.5},{size:5242881}
])('rejects invalid input %j before signing',async patch=>{
  expect((await invoke({...file,...patch})).statusCode).toBe(400)
  expect(send).not.toHaveBeenCalled()
  expect(getSignedUrl).not.toHaveBeenCalled()
})
it.each([['ConditionalCheckFailedException',409],['AccessDeniedException',503]])('withholds URL on %s',async(name,status)=>{
  send.mockRejectedValueOnce({name,message:url})
  const response = await invoke()
  expect(response.statusCode).toBe(status)
  expect(response.body).not.toContain(url)
  expect(JSON.parse(response.body)).not.toHaveProperty('uploadUrl')
})
it('fails closed without a table name',async()=>{
  vi.stubEnv('FILES_TABLE_NAME','')
  expect((await invoke()).statusCode).toBe(500)
  expect(send).not.toHaveBeenCalled()
  expect(getSignedUrl).not.toHaveBeenCalled()
})
