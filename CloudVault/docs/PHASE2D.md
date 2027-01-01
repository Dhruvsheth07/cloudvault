# Phase 2D • File downloads

## Request and response

Each row in src/MyFiles.jsx has its own Download button. It calls GET /files/{fileId}/download with a Cognito Bearer access token and no body. The shared GET helper retries one 401 with a refreshed session. The handler returns JSON with downloadUrl and expiresIn (120 seconds). All API responses set Cache-Control to no-store.

The temporary URL grants access to whoever holds it until it expires or the signing credentials expire. Keep it out of logs, telemetry and storage. The app checks for the expected HTTPS S3 origin in Mumbai and clicks a detached anchor with no referrer. The browser connects directly to S3 without the Cognito header. The app never fetches file bytes. The signed [S3 GetObject response overrides](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) request private, no-store caching, application/octet-stream and an attachment disposition. The [filename parameters](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Disposition) include a restricted ASCII fallback and an encoded UTF-8 name. Control characters, direction overrides and path separators are replaced.

Preparation errors appear on the affected row. Retrying requests a fresh link. Removing the row or signing out cancels outstanding link requests. Once the browser takes over, it handles S3 errors and transfer progress. The app cannot confirm a completed save or revoke an already issued link on logout. Attachment handling does not scan files for malicious content.

## Authorization and behavior

lambda/download-file/index.mjs relies on API Gateway's verified HTTP API v2 JWT claims. It requires token_use=access and an exact openid or aws.cognito.signin.user.admin scope. The subject follows list-files validation. UUID version and variant checks apply only to the file ID.

A strongly consistent GetItem uses the verified sub and path fileId. The returned userId, fileId, READY status and exact users/<sub>/<fileId> key must all match. The handler ignores owner and key inputs. It signs only that key in cloudvault-media-v1. Missing, foreign, mismatched and non-READY records share a 404. Invalid file IDs return 400, rejected claims 401, missing table configuration 500 and database or signing failures 503. Signing does not check for an object deleted outside CloudVault.

## Manual deployment in ap-south-1

1. Create a separate download-file Lambda with a supported Node.js runtime such as Node.js 22. Give its execution role basic Lambda logging plus the following read-only policy. Substitute your account ID. Keep S3 private. If using a customer-managed KMS key, check decrypt permissions for that key.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "dynamodb:GetItem",
      "Resource": "arn:aws:dynamodb:ap-south-1:<account-id>:table/CloudVaultFiles"
    },
    {
      "Effect": "Allow",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::cloudvault-media-v1/users/*"
    }
  ]
}
```

2. In Code → Upload from → .zip file select download-file.zip. Set handler index.handler and Configuration → Environment variables → FILES_TABLE_NAME to CloudVaultFiles. Use the existing bucket and regional S3 endpoint. No browser environment changes are required.
3. In the existing HTTP API add GET /files/{fileId}/download with a Lambda proxy integration using payload version 2.0. Attach the same JWT authorizer and required scopes as GET /files before exposing the route. Preserve the Cognito issuer and SPA client audience and allow the SRP scope aws.cognito.signin.user.admin. Restrict invocation to this API, stage, method and route. Avoid a public Lambda URL.
4. Keep API CORS for http://localhost:5173, GET and Authorization alongside existing upload settings. Allow unauthenticated OPTIONS preflight. Direct attachment navigation needs no additional S3 CORS rule. Check stage auto-deployment or deploy manually. Avoid logging request authorization headers or response bodies.
5. Verify a READY file with a Unicode name downloads as an attachment, another user receives 404 and a missing token is rejected. If a link expires, click Download again.

## Local verification

From CloudVault with the earlier phases' dependencies installed, run in PowerShell

```powershell
npm.cmd --prefix lambda/download-file ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf download-file.zip -C lambda/download-file index.mjs package.json package-lock.json node_modules
```

All 99 tests passed and the production build succeeded. The new lambda/download-file/index.test.mjs and src/App.test.jsx cases mock DynamoDB, signing, browser requests and navigation. They cover authorization, isolation, state, safe filename encoding, failures, token refresh, retries and cancellation. The extracted handler matched the source, imported independently and rejected missing claims. No live AWS download or deployment was performed.
