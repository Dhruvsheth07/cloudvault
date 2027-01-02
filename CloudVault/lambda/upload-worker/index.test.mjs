// @vitest-environment node
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {DynamoDBClient,GetItemCommand,UpdateItemCommand} from '@aws-sdk/client-dynamodb'
import {S3Client,HeadObjectCommand} from '@aws-sdk/client-s3'
import {handler} from './index.mjs'

const userId='17a402c3-568c-c8d0-4370-314370ce04da'
const fileId='835f5288-3421-421a-af00-d4a32ae698ac'
const key='users/'+userId+'/'+fileId
const bucket='cloudvault-media-v1'
const Key={userId:{S:userId},fileId:{S:fileId}}
const item={...Key,s3Key:{S:key},status:{S:'PENDING'},size:{N:'12'},contentType:{S:'image/png'}}
const ready={...item,status:{S:'READY'}}
const head={ContentLength:12,ContentType:'image/png',ETag:'"tag-2"'}
const notification=(object={},record={})=>({
  eventSource:'aws:s3',eventName:'ObjectCreated:Put',awsRegion:'ap-south-1',
  s3:{bucket:{name:bucket},object:{key:encodeURIComponent(key),size:12,eTag:'tag-2',...object}},
  ...record
})
const msg=(messageId,...Records)=>({eventSource:'aws:sqs',messageId,body:JSON.stringify({Records})})
const invoke=(...Records)=>handler({Records})
const run=(record=notification())=>invoke(msg('one',record))
const result=(...ids)=>({batchItemFailures:ids.map(itemIdentifier=>({itemIdentifier}))})
let db,s3,info,warn
beforeEach(()=>{
  vi.stubEnv('FILES_TABLE_NAME','FilesTest')
  info=vi.spyOn(console,'info').mockImplementation(()=>{})
  warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  db=vi.spyOn(DynamoDBClient.prototype,'send').mockResolvedValue({Item:item})
  s3=vi.spyOn(S3Client.prototype,'send').mockResolvedValue(head)
})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})

it('decodes once, reads consistently, verifies the object and updates only completion fields',async()=>{
  expect(await run()).toEqual(result())
  const [read,update]=db.mock.calls.map(([command])=>command)
  expect(read).toBeInstanceOf(GetItemCommand)
  expect(read.input).toEqual({TableName:'FilesTest',Key,ConsistentRead:true})
  expect(s3.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand)
  expect(s3.mock.calls[0][0].input).toEqual({Bucket:bucket,Key:key})
  expect(update).toBeInstanceOf(UpdateItemCommand)
  expect(update.input).toEqual({
    TableName:'FilesTest',Key,
    ConditionExpression:'#status = :pending AND s3Key = :key AND #size = :size AND contentType = :type',
    UpdateExpression:'SET #status = :ready, completedAt = :now, #etag = :etag',
    ExpressionAttributeNames:{'#status':'status','#size':'size','#etag':'ETag'},
    ExpressionAttributeValues:{':pending':{S:'PENDING'},':ready':{S:'READY'},':key':item.s3Key,
      ':size':item.size,':type':item.contentType,':now':{S:expect.stringMatching(/Z$/)},':etag':{S:head.ETag}}
  })
  expect(info.mock.calls).toEqual([['confirmed']])
})

it('acknowledges S3 test and unrelated events without AWS calls',async()=>{
  const test={messageId:'test',body:JSON.stringify({Event:'s3:TestEvent'})}
  expect(await invoke(test,msg('ignore',
    notification({},{eventName:'ObjectRemoved:Delete'}),
    notification({},{eventSource:'other'}),
    notification({},{awsRegion:'us-east-1'}),
    notification({},{s3:{bucket:{name:'other'}}}),
    notification({key:'other/'+userId+'/'+fileId}),
    notification({key:'users/bad/'+fileId}),
    notification({key:'users/'+userId+'/'+userId}),
    notification({key:key+'/extra'}),notification({key:key+'+'}),
    notification({key:encodeURIComponent(encodeURIComponent(key))})
  ))).toEqual(result())
  expect(db).not.toHaveBeenCalled()
  expect(s3).not.toHaveBeenCalled()
})

it('reports malformed messages individually alongside successful messages',async()=>{
  expect(await invoke({messageId:'json',body:'not json'},msg('empty'),msg('ok',notification()),
    msg('malformed',{}),msg('encoding',notification({key:'%bad'})),
    msg('missing',notification({key:undefined})),{messageId:'null',body:'null'}
  )).toEqual(result('json','empty','malformed','encoding','missing','null'))
  expect(s3).toHaveBeenCalledOnce()
})
it('does not silently accept an envelope without an SQS identifier',async()=>{
  await expect(invoke({body:'bad'})).rejects.toThrow('Invalid SQS envelope')
})
it('processes valid siblings but retries the containing message',async()=>{
  expect(await invoke(msg('mixed',{},notification()))).toEqual(result('mixed'))
  expect(s3).toHaveBeenCalledOnce()
})
it('accepts duplicates and events for deleted files without another update',async()=>{
  db.mockResolvedValueOnce({Item:item}).mockResolvedValueOnce({})
    .mockResolvedValueOnce({Item:ready}).mockResolvedValueOnce({})
  expect(await invoke(msg('first',notification()),msg('dup',notification()),msg('deleted',notification()))).toEqual(result())
  expect(db).toHaveBeenCalledTimes(4)
  expect(s3).toHaveBeenCalledOnce()
  expect(info.mock.calls).toEqual([['confirmed'],['already_ready'],['missing']])
})
it.each([{userId:{S:'other'}},{fileId:{S:'other'}},{s3Key:{S:'other'}},{status:{S:'UNKNOWN'}}])(
  'rejects inconsistent metadata %j before S3',async patch=>{
    db.mockResolvedValueOnce({Item:{...item,...patch}})
    expect(await run()).toEqual(result('one'))
    expect(s3).not.toHaveBeenCalled()
    expect(db).toHaveBeenCalledOnce()
  })
it.each([{ContentLength:13},{ContentType:'text/plain'},{ETag:undefined},{ETag:'"different"'}])(
  'retries a failed HEAD comparison %j without updating',async patch=>{
    s3.mockResolvedValueOnce({...head,...patch})
    expect(await run()).toEqual(result('one'))
    expect(db).toHaveBeenCalledOnce()
  })
it.each([{eTag:'different'},{size:50},{versionId:'old'}])('retries stale event %j',async patch=>{
  expect(await run(notification(patch))).toEqual(result('one'))
  expect(db).toHaveBeenCalledOnce()
})
it('checks a preexisting metadata ETag when present',async()=>{
  db.mockResolvedValueOnce({Item:{...item,ETag:{S:'other'}}})
  expect(await run()).toEqual(result('one'))
  expect(db).toHaveBeenCalledOnce()
})
it('handles multipart ETags as opaque strings',async()=>{
  expect(await run(notification({key,eTag:head.ETag},{eventName:'ObjectCreated:CompleteMultipartUpload'}))).toEqual(result())
})
it.each([['browser',ready,false],['deleted',undefined,false],['pending',item,true],
  ['inconsistent',{...ready,s3Key:{S:'other'}},true]])('rechecks a conflict with %s',async(_,latest,retry)=>{
  db.mockResolvedValueOnce({Item:item}).mockRejectedValueOnce({name:'ConditionalCheckFailedException'})
    .mockResolvedValueOnce({Item:latest})
  expect(await run()).toEqual(retry?result('one'):result())
  expect(db).toHaveBeenCalledTimes(3)
  expect(db.mock.calls[2][0]).toBeInstanceOf(GetItemCommand)
  expect(db.mock.calls[2][0].input).toEqual({TableName:'FilesTest',Key,ConsistentRead:true})
})
it.each(['read','head','update'])('retries only the failed %s message and logs no input',async stage=>{
  if(stage==='update') db.mockResolvedValueOnce({Item:item})
  const client=stage==='head'?s3:db
  client.mockRejectedValueOnce(new Error('sensitive '+key))
  expect(await invoke(msg('bad',notification()),msg('good',notification()))).toEqual(result('bad'))
  expect(warn.mock.calls).toEqual([['retry_requested']])
  expect(info.mock.calls).toEqual([['confirmed']])
})
it('retries if the table is not configured',async()=>{
  vi.stubEnv('FILES_TABLE_NAME',' ')
  expect(await run()).toEqual(result('one'))
  expect(db).not.toHaveBeenCalled()
})
