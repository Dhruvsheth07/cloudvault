import { DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const db = new DynamoDBClient({})
const s3 = new S3Client({})
const expiresIn = 120
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const reply = (statusCode, data) => ({
  statusCode, headers:{'Content-Type':'application/json', 'Cache-Control':'no-store'},
  body:JSON.stringify(data)
})

function attachment(value) {
  // Keep the header ASCII. Strip path separators, controls and directional overrides.
  const clean = (value || '').replace(/[\\/\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, '_')
  const name = !clean.trim() || /^\.+$/.test(clean.trim()) ? 'download' : clean
  const fallback = name.replace(/[^a-zA-Z0-9 ._-]/gu, '_')
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded
}

export async function handler(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims
  const userId = claims?.sub
  // Cognito subjects follow the list-files check, independent of the file UUID.
  if (claims?.token_use !== 'access' || typeof claims.scope !== 'string' ||
      !claims.scope.split(' ').some(s => s === 'openid' || s === 'aws.cognito.signin.user.admin') ||
      typeof userId !== 'string' || !/^[a-f0-9-]{36}$/i.test(userId)) {
    return reply(401, {error:'Unauthorized'})
  }

  const fileId = event.pathParameters?.fileId
  if (typeof fileId !== 'string' || !uuid.test(fileId)) return reply(400, {error:'Invalid file ID'})
  const TableName = process.env.FILES_TABLE_NAME?.trim()
  if (!TableName) return reply(500, {error:'Download unavailable'})

  try {
    const {Item} = await db.send(new GetItemCommand({
      TableName, Key:{userId:{S:userId}, fileId:{S:fileId}}, ConsistentRead:true
    }))
    const key = 'users/' + userId + '/' + fileId
    if (Item?.userId?.S !== userId || Item.fileId?.S !== fileId ||
        Item.status?.S !== 'READY' || Item.s3Key?.S !== key) {
      return reply(404, {error:'File not found'})
    }
    const command = new GetObjectCommand({
      Bucket:'cloudvault-media-v1', Key:key,
      ResponseContentDisposition:attachment(Item.fileName?.S),
      ResponseContentType:'application/octet-stream',
      ResponseCacheControl:'private, no-store'
    })
    const downloadUrl = await getSignedUrl(s3, command, {expiresIn})
    return reply(200, {downloadUrl, expiresIn})
  } catch {
    return reply(503, {error:'Download temporarily unavailable'})
  }
}
