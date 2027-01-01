import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb'
import { S3Client, HeadObjectCommand } from '@aws-sdk/client-s3'

const db = new DynamoDBClient({})
const s3 = new S3Client({})
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const reply = (statusCode, data) => ({
  statusCode, headers: {'Content-Type':'application/json', 'Cache-Control':'no-store'},
  body: JSON.stringify(data)
})
const missing = () => reply(404, {error:'File not found'})
const unverified = () => reply(409, {error:'Upload could not be verified'})

export async function handler(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims
  const userId = claims?.sub
  if (claims?.token_use !== 'access' || typeof claims.scope !== 'string' ||
      !claims.scope.split(' ').some(s => s === 'openid' || s === 'aws.cognito.signin.user.admin') ||
      typeof userId !== 'string' || !/^[a-f0-9-]{36}$/i.test(userId)) {
    return reply(401, {error:'Unauthorized'})
  }
  const fileId = event.pathParameters?.fileId
  if (typeof fileId !== 'string' || !uuid.test(fileId)) return reply(400, {error:'Invalid file ID'})
  const TableName = process.env.FILES_TABLE_NAME?.trim()
  if (!TableName) return reply(500, {error:'Completion unavailable'})

  const Key = {userId:{S:userId}, fileId:{S:fileId}}
  const expected = 'users/' + userId + '/' + fileId
  const ready = () => reply(200, {fileId, status:'READY'})
  async function readOwned() {
    const {Item} = await db.send(new GetItemCommand({TableName, Key, ConsistentRead:true}))
    if (Item?.userId?.S === userId && Item.fileId?.S === fileId && Item.s3Key?.S === expected) return Item
  }

  try {
    const item = await readOwned()
    if (!item) return missing()
    if (item.status?.S === 'READY') return ready()
    if (item.status?.S !== 'PENDING') return unverified()

    let head
    try {
      head = await s3.send(new HeadObjectCommand({Bucket:'cloudvault-media-v1', Key:expected}))
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404 || ['NotFound','NoSuchKey'].includes(error.name)) return unverified()
      throw error
    }
    if (!head.ETag || !head.ContentType || head.ContentLength !== Number(item.size?.N) ||
        head.ContentType !== item.contentType?.S) return unverified()

    try {
      await db.send(new UpdateItemCommand({
        TableName, Key,
        ConditionExpression: '#status = :pending AND s3Key = :key AND #size = :size AND contentType = :type',
        UpdateExpression: 'SET #status = :ready, completedAt = :now, #etag = :etag',
        ExpressionAttributeNames: {'#status':'status', '#size':'size', '#etag':'ETag'},
        ExpressionAttributeValues: {
          ':pending':{S:'PENDING'}, ':ready':{S:'READY'}, ':key':item.s3Key,
          ':size':item.size, ':type':item.contentType, ':now':{S:new Date().toISOString()},
          ':etag':{S:head.ETag}
        }
      }))
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error
      // Another request may have committed while we were checking S3.
      const latest = await readOwned()
      if (!latest) return missing()
      if (latest.status?.S !== 'READY') return unverified()
    }
    return ready()
  } catch {
    return reply(503, {error:'Completion temporarily unavailable'})
  }
}
