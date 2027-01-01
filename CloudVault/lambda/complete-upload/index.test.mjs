// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {DynamoDBClient,GetItemCommand,UpdateItemCommand} from '@aws-sdk/client-dynamodb'
import {S3Client,HeadObjectCommand} from '@aws-sdk/client-s3'
import {handler} from './index.mjs'

const userId = '17a402c3-568c-48d0-8370-314370ce04da'
const fileId = '498ca0ab-d2bd-499e-956c-9d08b32f37f5'
const key = 'users/' + userId + '/' + fileId
const claims = {sub:userId,token_use:'access',scope:'aws.cognito.signin.user.admin'}
const item = {userId:{S:userId},fileId:{S:fileId},s3Key:{S:key},size:{N:'8'},
  contentType:{S:'image/png'},status:{S:'PENDING'}}
const object = {ContentLength:8,ContentType:'image/png',ETag:'"example"'}
const invoke = (patch={},id=fileId)=>handler({
  requestContext:{authorizer:{jwt:{claims:{...claims,...patch}}}},
  pathParameters:{fileId:id},body:JSON.stringify({userId:'other',s3Key:'other',fileId:'other'})
})
let db,head
beforeEach(()=>{
  vi.stubEnv('FILES_TABLE_NAME','TestFiles')
  db=vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({Item:item})
  head=vi.spyOn(S3Client.prototype,'send').mockResolvedValue(object)
})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})

it('reads the verified owner, checks S3 and conditionally updates only completion fields',async()=>{
  const result=await invoke()
  expect(result.statusCode).toBe(200)
  expect(JSON.parse(result.body)).toEqual({fileId,status:'READY'})
  const [read,update]=db.mock.calls.map(([command])=>command)
  expect(read).toBeInstanceOf(GetItemCommand)
  const Key={userId:{S:userId},fileId:{S:fileId}}
  expect(read.input).toEqual({TableName:'TestFiles',Key,ConsistentRead:true})
  expect(head.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand)
  expect(head.mock.calls[0][0].input).toEqual({Bucket:'cloudvault-media-v1',Key:key})
  expect(update).toBeInstanceOf(UpdateItemCommand)
  expect(update.input).toMatchObject({
    TableName:'TestFiles',Key,
    ConditionExpression:'#status = :pending AND s3Key = :key AND #size = :size AND contentType = :type',
    UpdateExpression:'SET #status = :ready, completedAt = :now, #etag = :etag',
    ExpressionAttributeNames:{'#etag':'ETag','#status':'status','#size':'size'},
    ExpressionAttributeValues:{':pending':{S:'PENDING'},':ready':{S:'READY'},
      ':etag':{S:object.ETag},':now':{S:expect.stringMatching(/Z$/)}}
  })
})
it.each([{sub:''},{scope:'email'},{token_use:'id'},{scope:null}])('rejects invalid JWT claims %j',async patch=>{
  expect((await invoke(patch)).statusCode).toBe(401)
  expect(db).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
})
it('requires a UUID in the path',async()=>{
  expect((await invoke({},'../other')).statusCode).toBe(400)
  expect(db).not.toHaveBeenCalled()
})
it.each([undefined,{...item,userId:{S:'other'}},{...item,s3Key:{S:'users/other/key'}}])('conceals missing or foreign rows',async Item=>{
  db.mockResolvedValueOnce({Item})
  expect((await invoke()).statusCode).toBe(404)
  expect(head).not.toHaveBeenCalled()
  expect(db).toHaveBeenCalledOnce()
})
it.each([{ContentLength:9},{ContentType:'text/plain'},{ETag:undefined},null])('never updates an unverified object %j',async patch=>{
  if(patch) head.mockResolvedValueOnce({...object,...patch})
  else head.mockRejectedValueOnce({name:'NotFound'})
  expect((await invoke()).statusCode).toBe(409)
  expect(db).toHaveBeenCalledOnce()
})
it('skips S3 and writes for a duplicate completion',async()=>{
  db.mockResolvedValueOnce({Item:{...item,status:{S:'READY'}}})
  expect((await invoke({scope:'openid'})).statusCode).toBe(200)
  expect(head).not.toHaveBeenCalled()
  expect(db).toHaveBeenCalledOnce()
})
it.each([['READY',200],['PENDING',409]])('rechecks after a conditional race ending in %s',async(status,code)=>{
  db.mockResolvedValueOnce({Item:item}).mockRejectedValueOnce({name:'ConditionalCheckFailedException'})
    .mockResolvedValueOnce({Item:{...item,status:{S:status}}})
  expect((await invoke()).statusCode).toBe(code)
  expect(db.mock.calls[2][0].input.ConsistentRead).toBe(true)
})
it.each(['read','write','head'])('conceals internal %s failures',async step=>{
  if(step==='write') db.mockResolvedValueOnce({Item:item})
  const client=step==='head'?head:db
  client.mockRejectedValueOnce(new Error('private details'))
  const response=await invoke()
  expect(response.statusCode).toBe(503)
  expect(JSON.parse(response.body)).toEqual({error:'Completion temporarily unavailable'})
})
