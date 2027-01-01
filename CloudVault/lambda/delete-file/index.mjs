import { DynamoDBClient, GetItemCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb'
import { S3Client, DeleteObjectCommand } from '@aws-sdk/client-s3'

const db = new DynamoDBClient({})
const s3 = new S3Client({})
const uploadLifetimeMs = 120_000
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const reply = (statusCode, data) => ({
  statusCode, headers:{'Content-Type':'application/json', 'Cache-Control':'no-store'},
  body:JSON.stringify(data)
})
const missing = () => reply(404, {error:'File not found'})
const unavailable = () => reply(503, {error:'Deletion unavailable. Please retry.'})

export async function handler(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims
  const userId = claims?.sub
  if (claims?.token_use !== 'access' || typeof claims.scope !== 'string' ||
      !claims.scope.split(' ').some(s => s === 'openid' || s === 'aws.cognito.signin.user.admin') ||
      typeof userId !== 'string' || !/^[a-f0-9-]{36}$/i.test(userId)) {
    return reply(401, {error:'Unauthorized'})
  }
  if (event.requestContext.http?.method !== 'DELETE') return reply(405, {error:'Method not allowed'})
  const fileId = event.pathParameters?.fileId
  if (typeof fileId !== 'string' || !uuid.test(fileId)) return reply(400, {error:'Invalid file ID'})
  const TableName = process.env.FILES_TABLE_NAME?.trim()
  if (!TableName) return unavailable()

  const Key = {userId:{S:userId}, fileId:{S:fileId}}
  const key = 'users/' + userId + '/' + fileId
  let item
  try {
    const result = await db.send(new GetItemCommand({TableName, Key, ConsistentRead:true}))
    item = result.Item
  } catch { return unavailable() }

  if (item?.userId?.S !== userId || item.fileId?.S !== fileId ||
      item.status?.S !== 'READY' || item.s3Key?.S !== key) return missing()

  // Phase 2A writes createdAt after signing. Wait out the full PUT lifetime
  // before removing the object that currently blocks another conditional PUT.
  const stamp = item.createdAt?.S
  const created = Date.parse(stamp)
  if (!Number.isFinite(created) || new Date(created).toISOString() !== stamp) return missing()
  const remaining = created + uploadLifetimeMs - Date.now()
  if (remaining >= 0) {
    const retryAfterSeconds = Math.floor(remaining / 1000) + 1
    return reply(409, {
      error:'Upload link may still be active. Retry deletion in ' + retryAfterSeconds + ' seconds.',
      retryAfterSeconds
    })
  }

  try {
    await s3.send(new DeleteObjectCommand({Bucket:'cloudvault-media-v1', Key:key}))
  } catch { return unavailable() }

  // No cross-service transaction. A retry can repeat the same S3 delete.
  try {
    await db.send(new DeleteItemCommand({
      TableName, Key,
      ConditionExpression:'userId = :owner AND fileId = :id AND s3Key = :key AND #status = :ready AND createdAt = :created',
      ExpressionAttributeNames:{'#status':'status'},
      ExpressionAttributeValues:{
        ':owner':Key.userId, ':id':Key.fileId, ':key':{S:key},
        ':ready':{S:'READY'}, ':created':item.createdAt
      }
    }))
  } catch (error) {
    if (error.name === 'ConditionalCheckFailedException') return missing()
    return reply(503, {error:'Storage deletion succeeded. Retry to finish removing the file record.', code:'CLEANUP_PENDING'})
  }
  return reply(200, {fileId, deleted:true})
}
