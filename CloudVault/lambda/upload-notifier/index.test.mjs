// @vitest-environment node
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {SNSClient, PublishCommand} from '@aws-sdk/client-sns'
import {handler} from './index.mjs'

const stream = 'arn:aws:dynamodb:ap-south-1:000000000000:table/CloudVaultFiles/stream/test'
const topic = 'arn:aws:sns:ap-south-1:000000000000:CloudVaultUploadNotifications'
const image = status => ({status:{S:status}, fileName:{S:'private.txt'}, userId:{S:'private'}})
const transition = {
  eventSource:'aws:dynamodb', eventSourceARN:stream, eventName:'MODIFY',
  dynamodb:{OldImage:image('PENDING'), NewImage:image('READY')}
}
const invoke = (...Records) => handler({Records})
const matches = {
  eventSourceMatch:true, eventNameMatch:true, streamArnMatch:true,
  oldStatusMatch:true, newStatusMatch:true
}
let send, log
beforeEach(()=>{
  vi.stubEnv('FILES_STREAM_ARN',stream)
  vi.stubEnv('NOTIFICATION_TOPIC_ARN',topic)
  send = vi.spyOn(SNSClient.prototype,'send').mockResolvedValue({})
  log = vi.spyOn(console,'info').mockImplementation(()=>{})
})
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()})

it('awaits one static publish for the transition and excludes all stream data',async()=>{
  let finish
  send.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
  const pending=invoke(transition)
  expect(send).toHaveBeenCalledOnce()
  expect(log.mock.calls).toEqual([[matches]])
  const [command]=send.mock.calls[0]
  expect(command).toBeInstanceOf(PublishCommand)
  expect(command.input).toEqual({
    TopicArn:topic, Subject:'CloudVault upload confirmed',
    Message:'A file upload was successfully confirmed in CloudVault.'
  })
  finish({})
  await pending
  expect(log.mock.calls).toEqual([[matches],['notification_published']])
})

it.each([
  {eventName:'INSERT'}, {eventName:'REMOVE'}, {eventName:'OTHER'},
  {eventSource:'aws:s3'}, {eventSourceARN:stream+'-other'}, {eventSourceARN:undefined},
  {dynamodb:undefined}, {dynamodb:{NewImage:image('READY')}},
  {dynamodb:{OldImage:image('PENDING')}},
  {dynamodb:{OldImage:image('READY'),NewImage:image('READY')}},
  {dynamodb:{OldImage:image('READY'),NewImage:image('PENDING')}},
  {dynamodb:{OldImage:image('PENDING'),NewImage:image('PENDING')}},
  {dynamodb:{OldImage:image('PENDING'),NewImage:image('FAILED')}},
  {dynamodb:{OldImage:{status:{N:'1'}},NewImage:image('READY')}}
])('ignores nonmatching event %#',async patch=>{
  await invoke({...transition,...patch})
  expect(send).not.toHaveBeenCalled()
  expect(log.mock.calls).toEqual([[{
    eventSourceMatch:expect.any(Boolean), eventNameMatch:expect.any(Boolean),
    streamArnMatch:expect.any(Boolean), oldStatusMatch:expect.any(Boolean),
    newStatusMatch:expect.any(Boolean)
  }],['notification_ignored']])
})

it.each(['FILES_STREAM_ARN','NOTIFICATION_TOPIC_ARN'])('fails closed without %s',async key=>{
  vi.stubEnv(key,undefined)
  await expect(invoke(transition)).rejects.toThrow('notifier_configuration_missing')
  expect(send).not.toHaveBeenCalled()
})
it('throws a fixed failure for Lambda retry without leaking an SDK error',async()=>{
  send.mockRejectedValueOnce(new Error('private service details'))
  await expect(invoke(transition)).rejects.toThrow(/^notification_publish_failed$/)
  expect(log.mock.calls).toEqual([[matches]])
  await invoke(transition)
  expect(send).toHaveBeenCalledTimes(2)
})
it('publishes per matching record even on duplicate delivery',async()=>{
  await invoke(transition,{...transition,eventName:'REMOVE'},transition)
  expect(send).toHaveBeenCalledTimes(2)
})

it.each([
  ['eventSourceMatch',{eventSource:'aws:sqs'}],
  ['eventNameMatch',{eventName:'INSERT'}],
  ['streamArnMatch',{eventSourceARN:undefined,eventSourceArn:stream}],
  ['streamArnMatch',{eventSourceARN:stream+' '}],
  ['oldStatusMatch',{dynamodb:{OldImage:image('READY'),NewImage:image('READY')}}],
  ['newStatusMatch',{dynamodb:{OldImage:image('PENDING'),NewImage:{status:'READY'}}}]
])('isolates a failed %s without logging record values',async (field,patch)=>{
  await invoke({...transition,...patch})
  expect(send).not.toHaveBeenCalled()
  expect(log.mock.calls).toEqual([[{...matches,[field]:false}],['notification_ignored']])
})

it('accepts the Lambda DynamoDB MODIFY envelope and omits nested metadata from diagnostics',async()=>{
  const arn=stream.replace('/test','/2026-12-31T10:20:30.123')
  vi.stubEnv('FILES_STREAM_ARN',arn)
  await handler({Records:[{
    eventID:'private',eventVersion:'1.1',awsRegion:'ap-south-1',
    eventSource:'aws:dynamodb',eventSourceARN:arn,eventName:'MODIFY',
    dynamodb:{
      Keys:{userId:{S:'private'},fileId:{S:'private'}},
      StreamViewType:'NEW_AND_OLD_IMAGES',SequenceNumber:'123',
      OldImage:image('PENDING'),NewImage:image('READY')
    }
  }]})
  expect(log.mock.calls).toEqual([[matches],['notification_published']])
  expect(send).toHaveBeenCalledOnce()
})
