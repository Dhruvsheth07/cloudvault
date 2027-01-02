# Phase 2E • Delete a file

## User flow

My Files renders src/DeleteButton.jsx per row. Delete opens a native modal naming the file. Cancel or Escape dismisses it without sending a request. Confirming disables that row’s delete button until the request finishes. The app uses the existing access() helper, with one forced refresh on HTTP 401. A retry requires a new confirmation. Errors keep the row visible. A confirmed success removes the row and refreshes My Files from page one. A failed list refresh can be retried separately.

Signing out cancels pending browser requests. This cannot roll back a deletion already received by Lambda. Authentication, uploads, confirmation, listing and downloads retain their existing endpoints.

## API contract

Send DELETE /files/{fileId} with Authorization: Bearer <Cognito access token>. No body is required. The endpoint returns JSON with Cache-Control: no-store. Only HTTP 200 with the requested fileId and deleted set to true counts as success.

| HTTP | Meaning |
| --- | --- |
| 200 | S3 acknowledged DeleteObject and DynamoDB acknowledged the conditional DeleteItem |
| 400 | Malformed file UUID |
| 401 | Missing or invalid access-token claims. Gateway may also reject unauthorized requests with 403 |
| 404 | Missing, foreign, non-READY or invalid record, or a failed conditional match, including a concurrent deletion |
| 405 | Incorrect HTTP method |
| 409 | Upload link might still work. Wait retryAfterSeconds and confirm again |
| 503 | Storage or configuration error. Code CLEANUP_PENDING means S3 acknowledged deletion but metadata removal could not be confirmed |

The HTTP API v2 JWT authorizer verifies signature, time, issuer and audience. lambda/delete-file/index.mjs reads only requestContext.authorizer.jwt.claims for identity. It requires token_use=access, the existing openid or aws.cognito.signin.user.admin scope and the same 36-character hexadecimal/hyphen subject check as list-files. File IDs have a separate UUID check. Query parameters, headers and request bodies cannot override ownership or storage keys.

## Ordering and retries

1. GetItem uses ConsistentRead with the verified sub and path fileId. Both returned IDs, READY and the exact users/<sub>/<fileId> key must match. The server requires the ISO UTC createdAt format written by Phase 2A.
2. Phase 2A signs the PUT before writing createdAt. Deleting while the link is active could let a caller reuse the original conditional PUT once the object is gone. The handler waits until strictly more than 120 seconds after createdAt. At exactly 120 seconds it requests one more second. Keep this guard aligned with the upload signer if its expiry changes. This checks the window for starting a request, not whether any [transfer already in progress](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html) has finished.
3. DeleteObject targets only the derived key in cloudvault-media-v1, without a version ID. If S3 fails, the handler skips metadata deletion. With [S3 versioning](https://docs.aws.amazon.com/AmazonS3/latest/API/API_DeleteObject.html), deletion can create a delete marker and leave prior versions. This feature does not permanently erase every version.
4. After S3 success, [DeleteItem](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_DeleteItem.html) requires the original owner, file ID, key, READY status and creation timestamp. A changed record is never removed by an unconditional fallback. Concurrent requests can both reach S3, but only one can delete the matching row. A later call for a missing row returns 404 without touching S3.

**S3 and DynamoDB are not transactional.** A failed metadata write can leave a READY row pointing to a missing object. The row may still appear in My Files and downloading may fail. Retry repeats the same key deletion and attempts conditional cleanup again. Repeated deletes in versioned buckets can create additional markers. A network timeout can also obscure a successful operation. Refresh the list after a 404 to reconcile a stale row. This design relies on Phase 2A never reusing a file ID or key.

## Manual AWS setup in ap-south-1

1. Use a separate Node.js Lambda named delete-file with a supported runtime such as Node.js 22. Use the prepared execution role. Verify basic CloudWatch logging, dynamodb:GetItem and dynamodb:DeleteItem on CloudVaultFiles, and s3:DeleteObject on arn:aws:s3:::cloudvault-media-v1/users/*. No DeleteObjectVersion permission is needed.
2. In Code → Upload from → .zip file choose delete-file.zip. Set the handler to index.handler. Under Configuration → Environment variables set FILES_TABLE_NAME to CloudVaultFiles. Keep AWS keys out of Vite.
3. In the existing HTTP API add a Lambda proxy integration using payload format 2.0 for DELETE /files/{fileId}. Attach the same JWT authorizer and required route scopes as GET /files. Keep the existing pool issuer and SPA client audience. The route must accept aws.cognito.signin.user.admin for SRP. Restrict Lambda invocation to the intended API, stage, method and route. Do not expose a public function URL. Ensure the authorizer is attached before exposing the route, especially with automatic deployment.
4. In HTTP API CORS add DELETE alongside existing methods. Retain the frontend origin, Authorization header and unauthenticated OPTIONS preflight. S3 CORS is unchanged because Lambda performs deletion. Verify the stage or deploy the configured stage manually. The frontend continues to use VITE_API_BASE_URL.

## Local verification

From CloudVault with the preceding phases’ dependencies installed, run in PowerShell

```powershell
npm.cmd --prefix lambda/delete-file ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf delete-file.zip -C lambda/delete-file index.mjs package.json package-lock.json node_modules
```

All 122 mocked tests passed and Vite built successfully. lambda/delete-file/index.test.mjs checks authorization, ownership, malformed records, timing boundaries, S3-first ordering, failures and races. src/App.test.jsx checks cancellation, duplicate clicks, per-row state, retry and refresh. Tests simulate the native dialog methods in jsdom. No live AWS operations were performed.
