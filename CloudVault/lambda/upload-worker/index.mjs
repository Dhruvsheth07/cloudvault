import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb'
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3'

const db = new DynamoDBClient({})
const s3 = new S3Client({})
const bucket = 'cloudvault-media-v1'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const createdEvents = new Set(['ObjectCreated:Put', 'ObjectCreated:Post',
  'ObjectCreated:Copy', 'ObjectCreated:CompleteMultipartUpload'])

function required(value) {
  if (typeof value !== 'string' || !value) throw new Error('Malformed notification')
  return value
}

function parseRecord(record) {
  if (required(record?.eventSource) !== 'aws:s3' ||
      !createdEvents.has(required(record.eventName)) ||
      required(record.awsRegion) !== 'ap-south-1' ||
      required(record.s3?.bucket?.name) !== bucket) return null

  const object = record.s3.object
  const key = decodeURIComponent(required(object?.key).replace(/\+/g, ' '))
  const parts = key.split('/')
  const [prefix, userId, fileId] = parts
  if (parts.length !== 3 || prefix !== 'users' ||
      !/^[a-f0-9-]{36}$/i.test(userId) || !uuid.test(fileId)) return null
  return {key, userId, fileId, object}
}

// Notifications usually omit the surrounding quotes returned by HeadObject.
function tag(value) {
  const result = required(value).replace(/^"([^"]+)"$/, '$1')
  if (!result.trim() || result.includes('"')) throw new Error('Invalid ETag')
  return result
}

async function confirm({key, userId, fileId, object}) {
  const TableName = required(process.env.FILES_TABLE_NAME?.trim())
  const Key = {userId:{S:userId}, fileId:{S:fileId}}
  async function read() {
    const {Item} = await db.send(new GetItemCommand({TableName, Key, ConsistentRead:true}))
    if (!Item) return 'missing'
    if (Item.userId?.S !== userId || Item.fileId?.S !== fileId || Item.s3Key?.S !== key) {
      throw new Error('Record mismatch')
    }
    if (Item.status?.S === 'READY') return 'already_ready'
    if (Item.status?.S !== 'PENDING') throw new Error('Unexpected state')
    return Item
  }

  const item = await read()
  if (typeof item === 'string') return item
  const head = await s3.send(new HeadObjectCommand({Bucket:bucket, Key:key}))
  const etag = tag(head.ETag)
  if (!Number.isSafeInteger(head.ContentLength) || head.ContentLength < 1 ||
      head.ContentLength !== Number(item.size?.N) ||
      !head.ContentType || head.ContentType !== item.contentType?.S ||
      (object.size !== undefined && object.size !== head.ContentLength) ||
      (object.eTag !== undefined && tag(object.eTag) !== etag) ||
      (item.ETag !== undefined && tag(item.ETag.S) !== etag) ||
      (object.versionId != null && object.versionId !== head.VersionId)) {
    throw new Error('Verification failed')
  }

  try {
    await db.send(new UpdateItemCommand({
      TableName, Key,
      ConditionExpression:'#status = :pending AND s3Key = :key AND #size = :size AND contentType = :type',
      UpdateExpression:'SET #status = :ready, completedAt = :now, #etag = :etag',
      ExpressionAttributeNames:{'#status':'status', '#size':'size', '#etag':'ETag'},
      ExpressionAttributeValues:{
        ':pending':{S:'PENDING'}, ':ready':{S:'READY'}, ':key':item.s3Key,
        ':size':item.size, ':type':item.contentType, ':now':{S:new Date().toISOString()},
        ':etag':{S:head.ETag}
      }
    }))
    return 'confirmed'
  } catch (error) {
    if (error.name !== 'ConditionalCheckFailedException') throw error
    const latest = await read()
    if (typeof latest === 'string') return latest
    throw error
  }
}

async function processMessage(message) {
  const body = JSON.parse(message.body)
  if (body?.Event === 's3:TestEvent' && !body.Records) {
    console.info('test_ignored')
    return
  }
  if (!Array.isArray(body?.Records) || !body.Records.length) throw new Error('Invalid envelope')

  // Retry at SQS message granularity, but still process other records in this body.
  let failed = false
  for (const record of body.Records) {
    try {
      const target = parseRecord(record)
      console.info(target ? await confirm(target) : 'unrelated_ignored')
    } catch {
      failed = true
    }
  }
  if (failed) throw new Error('Record failed')
}

export async function handler(event) {
  // Without a message ID a partial acknowledgement would risk silent loss.
  if (!Array.isArray(event?.Records) || event.Records.some(m => !m?.messageId || typeof m.messageId !== 'string')) {
    throw new Error('Invalid SQS envelope')
  }
  const batchItemFailures = []
  for (const message of event.Records) {
    try {
      await processMessage(message)
    } catch {
      console.warn('retry_requested')
      batchItemFailures.push({itemIdentifier:message.messageId})
    }
  }
  return {batchItemFailures}
}
