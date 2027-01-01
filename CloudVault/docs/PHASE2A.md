# Phase 2A • Upload metadata

The frontend and upload handler are implemented and tested locally. No AWS resources were changed. The handler is in `lambda/upload-url/index.mjs`. Its separate package.json and package-lock.json keep the AWS SDK dependencies out of the browser bundle.

## Browser changes

`src/upload.js` sends the original File.name as fileName in the authenticated POST /upload-url. Example request body for a five-byte text file

```json
{"fileName":"hello.txt","contentType":"text/plain","size":5}
```

Cognito and the rest of the upload flow stay unchanged. The browser sends the access token to API Gateway only. It sends the file directly to S3 with the signed Content-Type and If-None-Match headers. The browser supplies Content-Length. Only an S3 2xx response means upload success.

## Upload handler

API Gateway validates the JWT issuer, audience, signature and expiry. Keep the authorizer attached and restrict invocation to trusted sources. The supplied handler checks token_use=access, an existing allowed scope (openid or aws.cognito.signin.user.admin) and the format of sub. The route can be stricter. No scope changes are required for this phase.

Lambda accepts a nonblank fileName up to 255 UTF-8 bytes. It rejects slash and backslash, control characters, unpaired surrogates and the path components . and .. even with surrounding spaces. The original Unicode name is display metadata only. The server generates a random UUID and constructs `users/<verified sub>/<fileId>` regardless of any owner, key or ID sent by the client.

The URL is signed locally for 120 seconds with content-length, content-type and if-none-match. Signing comes first so a signing failure cannot create a row. Lambda then waits for DynamoDB before returning fileId, key, uploadUrl and headers. A missing table setting returns 500, a duplicate item returns 409 and other write failures return 503. None of these responses includes a URL.

## DynamoDB contract

S3 holds the bytes. CloudVaultFiles holds one small item per upload attempt. A composite primary key means two users can have distinct file collections and one user can have several files with the same display name.

| Attribute | DynamoDB type | Source |
| --- | --- | --- |
| userId | String, partition key | Verified Cognito sub |
| fileId | String, sort key | Server-generated file identifier |
| fileName | String | Validated display name from the request |
| s3Key | String | Existing server-generated object key |
| size | Number | Requested byte count |
| contentType | String | Validated MIME type |
| createdAt | String | Server UTC timestamp in ISO 8601 format |
| status | String | PENDING |

Keep the API Gateway JWT authorizer and all Lambda access-token checks. Never use request fields for ownership or the storage key. Preserve TXT, PDF, PNG and JPEG limits of 1 through 5,242,880 bytes. Do not store credentials, tokens or signed URLs in the item.

Await a conditional [PutItem](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_PutItem.html) with `attribute_not_exists(userId) AND attribute_not_exists(fileId)` before releasing the URL. DynamoDB checks the exact key pair atomically so an existing item cannot be overwritten. A collision, denied write or unavailable table must result in an error without a URL.

PENDING records issuance of an upload attempt. It does not prove the object exists. Even successful uploads remain PENDING in this phase. Canceled or failed attempts can leave records behind, and retrying requests a fresh URL and can create another item.

## Manual deployment checklist for the owner

1. In ap-south-1 verify CloudVaultFiles has exactly the String partition and sort keys above. Only key attributes need to be defined in the table schema.
2. In Lambda → existing upload function → Configuration → Permissions, open the execution role. Preserve existing S3 and log permissions. Add only this DynamoDB permission, replacing the account placeholder with the table owner's AWS account ID. The browser needs no DynamoDB access.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "dynamodb:PutItem",
    "Resource": "arn:aws:dynamodb:ap-south-1:<account-id>:table/CloudVaultFiles"
  }]
}
```

3. Under Configuration → Environment variables, preserve existing entries and set the Lambda-only variable `FILES_TABLE_NAME=CloudVaultFiles`. Keep this out of Vite.
4. Back up the deployed code and configuration. After running the local checks below, create a [deployment ZIP](https://docs.aws.amazon.com/lambda/latest/dg/nodejs-package.html) from CloudVault in PowerShell. This puts index.mjs and its dependencies at the archive root and excludes tests and local settings.

```powershell
Push-Location lambda/upload-url
Compress-Archive -Path index.mjs,package.json,node_modules -DestinationPath "$env:TEMP\cloudvault-upload-url.zip"
Pop-Location
```

   In the existing Lambda choose Code → Upload from → .zip file, select the archive in your Temp folder and save. Verify the handler is `index.handler` and the Node.js runtime supports the packaged SDK. Preserve existing layers. If API Gateway targets an alias, publish a version and point the alias at that version after verification.
5. Keep POST /upload-url, its authorizer, the access-token scope, CORS and S3 signing settings intact. Coordinate the frontend rollout with the Lambda change since older clients omit fileName.

## Local checks

From CloudVault on a fresh checkout, install both dependency sets before testing.

```powershell
npm.cmd ci
npm.cmd --prefix lambda/upload-url ci
npm.cmd test
npm.cmd run build
```

All 37 tests passed and the Vite build succeeded. The 15 frontend tests in `src/App.test.jsx` cover authentication and uploads including Unicode filenames and no S3 PUT after a 503. The 22 cases in `lambda/upload-url/index.test.mjs` mock the presigner and DynamoDB send method while checking the actual SDK commands, ownership, JWT checks, validation, signed headers, expiry and write failures. No deployed service was exercised.
