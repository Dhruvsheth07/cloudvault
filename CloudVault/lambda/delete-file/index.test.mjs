// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {DynamoDBClient,GetItemCommand,DeleteItemCommand} from '@aws-sdk/client-dynamodb'
import {S3Client,DeleteObjectCommand} from '@aws-sdk/client-s3'
import {handler} from './index.mjs'

const sub='17a402c3-568c-c8d0-4370-314370ce04da'
const fileId='835f5288-3421-421a-af00-d4a32ae698ac'
const key='users/'+sub+'/'+fileId
const createdAt='2027-01-01T10:00:00.000Z'
const item={userId:{S:sub},fileId:{S:fileId},s3Key:{S:key},status:{S:'READY'},createdAt:{S:createdAt}}
const invoke=(patch={},id=fileId,method='DELETE')=>handler({
  version:'2.0',requestContext:{http:{method},authorizer:{jwt:{claims:{
    sub,token_use:'access',scope:'aws.cognito.signin.user.admin',...patch
  }}}},pathParameters:{fileId:id},queryStringParameters:{userId:'someone',key:'other'},
  body:JSON.stringify({s3Key:'someone/other',userId:'other',createdAt:'2000-01-01'})
})
let db,s3,now
beforeEach(()=>{
  vi.stubEnv('FILES_TABLE_NAME','TestFiles')
  now=vi.spyOn(Date,'now').mockReturnValue(Date.parse(createdAt)+120001)
  db=vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({Item:item})
  s3=vi.spyOn(S3Client.prototype,'send').mockResolvedValue({})
})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})

it('uses the verified owner, waits for S3 and deletes only the original READY item',async()=>{
  let finish
  s3.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const pending=invoke({scope:'email openid'})
  await vi.waitFor(()=>expect(s3).toHaveBeenCalledOnce())
  expect(db).toHaveBeenCalledOnce()
  const read=db.mock.calls[0][0]
  expect(read).toBeInstanceOf(GetItemCommand)
  const Key={userId:{S:sub},fileId:{S:fileId}}
  expect(read.input).toEqual({TableName:'TestFiles',Key,ConsistentRead:true})
  const command=s3.mock.calls[0][0]
  expect(command).toBeInstanceOf(DeleteObjectCommand)
  expect(command.input).toEqual({Bucket:'cloudvault-media-v1',Key:key})
  finish({})
  const result=await pending
  expect(result.statusCode).toBe(200)
  expect(JSON.parse(result.body)).toEqual({deleted:true,fileId})
  const deletion=db.mock.calls[1][0]
  expect(deletion).toBeInstanceOf(DeleteItemCommand)
  expect(deletion.input).toEqual({
    TableName:'TestFiles',Key,
    ConditionExpression:'userId = :owner AND fileId = :id AND s3Key = :key AND #status = :ready AND createdAt = :created',
    ExpressionAttributeNames:{'#status':'status'},
    ExpressionAttributeValues:{':owner':Key.userId,':id':Key.fileId,':key':{S:key},':ready':{S:'READY'},':created':{S:createdAt}}
  })
})
it.each([{token_use:'id'},{scope:'openid.extra'},{scope:undefined},{sub:'bad'},{sub:null}])('rejects unauthorized claims %j',async patch=>{
  expect((await invoke(patch)).statusCode).toBe(401)
  expect(db).not.toHaveBeenCalled()
  expect(s3).not.toHaveBeenCalled()
})
it('requires claims, DELETE and a separate valid file UUID',async()=>{
  expect((await handler({requestContext:{}})).statusCode).toBe(401)
  expect((await invoke({},fileId,'GET')).statusCode).toBe(405)
  expect((await invoke({},sub)).statusCode).toBe(400)
  expect(db).not.toHaveBeenCalled()
  expect(s3).not.toHaveBeenCalled()
})
it.each([undefined,{...item,userId:{S:'other'}},{...item,fileId:{S:'foreign'}},
  {...item,status:{S:'PENDING'}},{...item,s3Key:{S:'other'}},{...item,createdAt:undefined},
  {...item,createdAt:{S:'invalid'}}])('hides missing, foreign and invalid records',async Item=>{
  db.mockResolvedValueOnce({Item})
  expect((await invoke()).statusCode).toBe(404)
  expect(db).toHaveBeenCalledOnce()
  expect(s3).not.toHaveBeenCalled()
})
it.each([[50000,71],[119999,1],[120000,1]])('protects the original PUT window at %i ms',async(elapsed,seconds)=>{
  now.mockReturnValue(Date.parse(createdAt)+elapsed)
  const result=await invoke()
  expect(result.statusCode).toBe(409)
  expect(JSON.parse(result.body).retryAfterSeconds).toBe(seconds)
  expect(db).toHaveBeenCalledOnce()
  expect(s3).not.toHaveBeenCalled()
})
it('does not touch storage if the consistent read fails',async()=>{
  db.mockRejectedValueOnce(new Error('private'))
  expect((await invoke()).statusCode).toBe(503)
  expect(s3).not.toHaveBeenCalled()
})
it('never deletes metadata if S3 fails',async()=>{
  s3.mockRejectedValueOnce(new Error('private'))
  const result=await invoke()
  expect(result.statusCode).toBe(503)
  expect(result.body).not.toContain('private')
  expect(db).toHaveBeenCalledOnce()
})
it('allows cleanup retry after S3 succeeded but DeleteItem failed',async()=>{
  db.mockResolvedValueOnce({Item:item}).mockRejectedValueOnce(new Error('private'))
  const result=await invoke()
  expect(result.statusCode).toBe(503)
  expect(JSON.parse(result.body).code).toBe('CLEANUP_PENDING')
  expect((await invoke()).statusCode).toBe(200)
  expect(s3).toHaveBeenCalledTimes(2)
  expect(s3.mock.calls[0][0].input).toEqual(s3.mock.calls[1][0].input)
})
it('allows only one concurrent conditional delete and skips S3 on subsequent misses',async()=>{
  let exists=true
  db.mockImplementation(async command=>{
    if(command instanceof GetItemCommand) return exists?{Item:item}:{}
    if(!exists) throw Object.assign(new Error(),{name:'ConditionalCheckFailedException'})
    exists=false
    return {}
  })
  const results=await Promise.all([invoke(),invoke()])
  expect(results.map(r=>r.statusCode).sort()).toEqual([200,404])
  expect((await invoke()).statusCode).toBe(404)
  expect(s3).toHaveBeenCalledTimes(2)
})
