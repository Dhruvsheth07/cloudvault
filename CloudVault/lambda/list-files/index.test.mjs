// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {DynamoDBClient,QueryCommand} from '@aws-sdk/client-dynamodb'
import {handler} from './index.mjs'

const owner='17a402c3-568c-48d0-8370-314370ce04da'
const other='498ca0ab-d2bd-499e-956c-9d08b32f37f5'
const id='835f5288-3421-421a-af00-d4a32ae698ac'
const item={userId:{S:owner},fileId:{S:id},status:{S:'READY'},size:{N:'64'},
  fileName:{S:'report.pdf'},contentType:{S:'application/pdf'},s3Key:{S:'private'},
  uploadUrl:{S:'private'},createdAt:{S:'2026-01-01T12:00:00Z'},completedAt:{S:'2026-01-01T12:01:00Z'}}
const invoke=(query={},patch={})=>handler({
  version:'2.0',requestContext:{http:{method:'GET'},authorizer:{jwt:{claims:{
    sub:owner,scope:'aws.cognito.signin.user.admin',token_use:'access',...patch
  }}}},queryStringParameters:query
})
let send
beforeEach(()=>{
  vi.spyOn(console,'warn').mockImplementation(()=>{})
  vi.stubEnv('FILES_TABLE_NAME','FilesTest')
  send=vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({})
})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})

it('queries the verified partition and exposes only six fields of owned READY items',async()=>{
  send.mockResolvedValueOnce({Items:[item,{...item,status:{S:'PENDING'}},{...item,userId:{S:other}}]})
  const response=await invoke({userId:other,limit:'9000'})
  expect(response.statusCode).toBe(200)
  const command=send.mock.calls[0][0]
  expect(command).toBeInstanceOf(QueryCommand)
  expect(command.input).toMatchObject({TableName:'FilesTest',Limit:50,ConsistentRead:true,
    KeyConditionExpression:'userId = :owner',FilterExpression:'#status = :ready',
    ExpressionAttributeValues:{':owner':{S:owner},':ready':{S:'READY'}}})
  expect(JSON.parse(response.body)).toEqual({files:[{fileId:id,fileName:'report.pdf',size:64,
    contentType:'application/pdf',createdAt:item.createdAt.S,completedAt:item.completedAt.S}],nextCursor:null})
})
it('continues after empty filtered pages and always binds the cursor to the current owner',async()=>{
  send.mockResolvedValueOnce({Items:[],LastEvaluatedKey:{userId:{S:owner},fileId:{S:id}}})
  const page=JSON.parse((await invoke()).body)
  expect(page).toEqual({files:[],nextCursor:id})
  expect(send).toHaveBeenCalledOnce()
  const last=await invoke({cursor:page.nextCursor,userId:owner},{sub:other,scope:'openid'})
  expect(send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({userId:{S:other},fileId:{S:id}})
  expect(JSON.parse(last.body)).toEqual({files:[],nextCursor:null})
})
it.each([{sub:undefined},{sub:'invalid'},{scope:'email'},{token_use:'id'},{scope:null}])('rejects invalid claims %j',async patch=>{
  expect((await invoke({},patch)).statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
})
it.each(['','../bad',JSON.stringify({userId:other,fileId:id}),id+','+id,'x'.repeat(200)])('rejects invalid cursor %s',async cursor=>{
  expect((await invoke({cursor})).statusCode).toBe(400)
  expect(send).not.toHaveBeenCalled()
})
it('returns a generic failure on DynamoDB errors',async()=>{
  send.mockRejectedValueOnce(new Error('internal table details'))
  const response=await invoke()
  expect(response.statusCode).toBe(503)
  expect(response.body).not.toContain('internal')
})
it('requires a configured table',async()=>{
  vi.stubEnv('FILES_TABLE_NAME','')
  expect((await invoke()).statusCode).toBe(500)
  expect(send).not.toHaveBeenCalled()
})
it('accepts the upload handlers’ subject format without relaxing cursor validation',async()=>{
  const sub='17a402c3-568c-c8d0-4370-314370ce04da'
  const response=await invoke({userId:other},{sub,scope:'email aws.cognito.signin.user.admin'})
  expect(response.statusCode).toBe(200)
  expect(send.mock.calls[0][0].input.ExpressionAttributeValues[':owner']).toEqual({S:sub})
  expect((await invoke({cursor:sub},{sub})).statusCode).toBe(400)
  expect(send).toHaveBeenCalledOnce()
})
it('rejects missing authorizer claims despite client input and logs only booleans',async()=>{
  const result=await handler({version:'2.0',requestContext:{},queryStringParameters:{userId:owner},
    headers:{authorization:'Bearer mock'}})
  expect(result.statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
  expect(console.warn.mock.calls).toEqual([[{
    claimsPresent:false,validTokenUse:false,validSubFormat:false,expectedScopePresent:false
  }]])
})
it('rejects scope substrings and reports only the failed check',async()=>{
  expect((await invoke({},{scope:'email openid.extra'})).statusCode).toBe(401)
  expect(send).not.toHaveBeenCalled()
  expect(console.warn.mock.calls).toEqual([[{
    claimsPresent:true,validTokenUse:true,validSubFormat:true,expectedScopePresent:false
  }]])
})
