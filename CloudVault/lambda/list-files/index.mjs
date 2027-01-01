import { DynamoDBClient, QueryCommand } from '@aws-sdk/client-dynamodb'

const db = new DynamoDBClient({})
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const validId = value => typeof value === 'string' && uuid.test(value)
const reply = (statusCode, data) => ({
  statusCode, headers: {'Content-Type':'application/json', 'Cache-Control':'no-store'},
  body: JSON.stringify(data)
})

export async function handler(event) {
  const claims = event.requestContext?.authorizer?.jwt?.claims
  const userId = claims?.sub
  // Match the upload handlers' subject check. UUID version/variant rules apply only to file IDs.
  const claimsPresent = Boolean(claims)
  const validTokenUse = claims?.token_use === 'access'
  const validSubFormat = typeof userId === 'string' && /^[a-f0-9-]{36}$/i.test(userId)
  const expectedScopePresent = typeof claims?.scope === 'string' &&
    claims.scope.split(' ').some(scope => scope === 'openid' || scope === 'aws.cognito.signin.user.admin')
  if (!claimsPresent || !validTokenUse || !validSubFormat || !expectedScopePresent) {
    console.warn({claimsPresent, validTokenUse, validSubFormat, expectedScopePresent})
    return reply(401, {error:'Unauthorized'})
  }

  const cursor = event.queryStringParameters?.cursor
  if (cursor !== undefined && !validId(cursor)) return reply(400, {error:'Invalid cursor'})
  const TableName = process.env.FILES_TABLE_NAME?.trim()
  if (!TableName) return reply(500, {error:'File listing unavailable'})

  try {
    const {Items = [], LastEvaluatedKey} = await db.send(new QueryCommand({
      TableName, ConsistentRead:true, Limit:50,
      KeyConditionExpression:'userId = :owner',
      FilterExpression:'#status = :ready',
      ProjectionExpression:'userId, fileId, #status, fileName, #size, contentType, createdAt, completedAt',
      ExpressionAttributeNames:{'#status':'status','#size':'size'},
      ExpressionAttributeValues:{':owner':{S:userId}, ':ready':{S:'READY'}},
      ...(cursor && {ExclusiveStartKey:{userId:{S:userId}, fileId:{S:cursor}}})
    }))
    const files = Items.filter(item => item.userId?.S === userId && item.status?.S === 'READY')
      .map(item => ({
        fileId:item.fileId.S, fileName:item.fileName.S, size:Number(item.size.N),
        contentType:item.contentType.S, createdAt:item.createdAt.S, completedAt:item.completedAt.S
      }))
    // DynamoDB applies the limit before filtering, even when no READY items remain.
    let nextCursor = null
    if (LastEvaluatedKey && Object.keys(LastEvaluatedKey).length) {
      if (LastEvaluatedKey.userId?.S !== userId || !validId(LastEvaluatedKey.fileId?.S)) {
        return reply(503, {error:'File listing unavailable'})
      }
      nextCursor = LastEvaluatedKey.fileId.S
    }
    return reply(200, {files, nextCursor})
  } catch {
    return reply(503, {error:'File listing unavailable'})
  }
}
