import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { randomUUID } from 'node:crypto';

const s3 = new S3Client({});
const dynamo = new DynamoDBClient({});
const MAX_BYTES = 5 * 1024 * 1024;
const types = new Set(['text/plain', 'application/pdf', 'image/png', 'image/jpeg']);
const reply = (statusCode, data) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(data)
});

export const handler = async (event) => {
    const claims = event.requestContext?.authorizer?.jwt?.claims;
    const userId = claims?.sub;

    if (claims?.token_use !== 'access' ||
        !claims.scope?.split(' ').some(scope =>
            scope === 'openid' || scope === 'aws.cognito.signin.user.admin'
        ) ||
        !/^[a-f0-9-]{36}$/i.test(userId ?? '')) {
        return reply(401, { error: 'Unauthorized' });
    }

    let data;
    try {
        data = JSON.parse(event.body ?? '{}');
    } catch {
        return reply(400, { error: 'Invalid JSON' });
    }

    const { fileName, contentType, size } = data ?? {};
    if (typeof fileName !== 'string' || !fileName.trim() ||
        Buffer.byteLength(fileName, 'utf8') > 255 ||
        /^[.]{1,2}$/.test(fileName.trim()) || /[\\/\p{Cc}\p{Cs}]/u.test(fileName)) {
        return reply(400, { error: 'Invalid file name (maximum 255 UTF-8 bytes)' });
    }
    if (!types.has(contentType) || !Number.isInteger(size) || size < 1 || size > MAX_BYTES) {
        return reply(400, { error: 'Invalid file type or size (maximum 5 MB)' });
    }

    const tableName = process.env.FILES_TABLE_NAME?.trim();
    if (!tableName) return reply(500, { error: 'Upload storage is not configured' });

    const fileId = randomUUID();
    const key = `users/${userId}/${fileId}`;
    const command = new PutObjectCommand({
        Bucket: 'cloudvault-media-v1',
        Key: key,
        ContentType: contentType,
        ContentLength: size,
        IfNoneMatch: '*'
    });
    const uploadUrl = await getSignedUrl(s3, command, {
        expiresIn: 120,
        signableHeaders: new Set(['content-length', 'content-type', 'if-none-match'])
    });
    // Only release the signed URL once this exact user/file pair is reserved.
    try {
        await dynamo.send(new PutItemCommand({
            TableName: tableName,
            ConditionExpression: 'attribute_not_exists(userId) AND attribute_not_exists(fileId)',
            Item: {
                userId: { S: userId },
                fileId: { S: fileId },
                fileName: { S: fileName },
                s3Key: { S: key },
                size: { N: String(size) },
                contentType: { S: contentType },
                createdAt: { S: new Date().toISOString() },
                status: { S: 'PENDING' }
            }
        }));
    } catch (error) {
        if (error.name === 'ConditionalCheckFailedException') {
            return reply(409, { error: 'File ID already reserved. Retry the upload.' });
        }
        return reply(503, { error: 'Could not save upload metadata' });
    }
    return reply(200, {
        fileId, key, uploadUrl,
        headers: { 'Content-Type': contentType, 'If-None-Match': '*' }
    });
};
