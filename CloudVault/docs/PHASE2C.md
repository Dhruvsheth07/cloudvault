# Phase 2C • My Files

## What changed

- lambda/list-files/index.mjs implements the authenticated HTTP API v2 route. Its package.json and lockfile isolate the DynamoDB SDK from the frontend and other handlers.
- src/MyFiles.jsx fetches files on mount using access() and retries one 401 with a forced refresh. It shows name, MIME type, size and local completion date. Load more appends pages. On error, existing rows remain and Retry loading files repeats the same page.
- src/App.jsx mounts the list only on the private dashboard. Sign-out and session expiry unmount it, clearing rows and pagination. Successful confirmation remounts it on page one. Cleanup aborts the previous request and late results are ignored. No list data is persisted. Upload and confirmation retries remain separate.
- src/App.test.jsx distinguishes GET from POST mocks and checks paging, errors, stale responses, refresh and account changes. lambda/list-files/index.test.mjs exercises authorization, partition isolation, filtering, output fields, cursor validation, empty pages and failures.

## Request and response

Send GET /files with Authorization: Bearer <Cognito access token>. No request body is required. For subsequent pages send GET /files?cursor=<nextCursor>. Example HTTP 200 response

```json
{
  "files": [{
    "fileId": "835f5288-3421-421a-af00-d4a32ae698ac",
    "fileName": "report.pdf",
    "size": 2048,
    "contentType": "application/pdf",
    "createdAt": "2026-01-01T12:00:00.000Z",
    "completedAt": "2026-01-01T12:01:00.000Z"
  }],
  "nextCursor": null
}
```

Size is in bytes. Both dates are UTC ISO timestamps. Invalid cursors return 400, failed Lambda claim checks return 401, missing table configuration returns 500 and database failures return 503. Gateway authorization may also return 401 or 403. Responses use no-store.

The handler reads only the JWT sub for ownership. It makes one strongly consistent [DynamoDB Query](https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_Query.html) per page, restricted to that partition. DynamoDB evaluates at most 50 items before filtering by READY. The handler checks owner and status again and explicitly selects six public fields. It never reads S3.

The cursor is the UUID sort key from LastEvaluatedKey. The server validates its format and combines it with the current verified sub for ExclusiveStartKey. Changing a cursor only changes the starting position within that user's partition. No client-supplied owner or page size is used. Continue until nextCursor is null, including when files is empty. Results are ordered by fileId, so a new upload may appear on a later page. A refresh starts over.

## Manual AWS setup in Mumbai

1. Create the list-files Lambda in ap-south-1 using a supported Node.js runtime such as Node.js 22. Use a separate execution role with basic Lambda logging and the following table permission. Replace the account placeholder. No S3, Scan or write permission is needed.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "dynamodb:Query",
    "Resource": "arn:aws:dynamodb:ap-south-1:<account-id>:table/CloudVaultFiles"
  }]
}
```

2. Choose Code → Upload from → .zip file and select list-files.zip. Set handler index.handler and Configuration → Environment variables → FILES_TABLE_NAME to CloudVaultFiles. The SDK uses the Lambda region. Keep the existing userId String partition key and fileId String sort key.
3. In the existing API Gateway HTTP API, add a Lambda proxy integration to list-files using payload version 2.0. Create GET /files and attach that integration. Restrict Lambda invocation permission to the intended API, stage and GET /files route. Avoid public function URLs and untrusted direct invocations.
4. Under Authorization attach the existing [Cognito JWT authorizer](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html) before exposing the route. Retain issuer https://cognito-idp.ap-south-1.amazonaws.com/<pool-id>, SPA client audience and the same route scopes as upload completion. Include aws.cognito.signin.user.admin for SRP. The Lambda requires token_use=access and either that exact scope or openid. It relies on Gateway to verify the JWT signature, issuer, audience and expiry.
5. Under CORS retain http://localhost:5173 and existing methods and headers. Allow GET alongside POST, Authorization and Content-Type. Allow unauthenticated OPTIONS preflight. Keep S3 CORS unchanged. Check auto-deployment or deploy the configured stage manually. The existing VITE_API_BASE_URL still applies.

## Local checks and packaging

From CloudVault on a fresh checkout in PowerShell run

```powershell
npm.cmd ci
npm.cmd --prefix lambda/upload-url ci
npm.cmd --prefix lambda/complete-upload ci
npm.cmd --prefix lambda/list-files ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf list-files.zip -C lambda/list-files index.mjs package.json package-lock.json node_modules
```

All 76 mocked tests passed. The Vite production build succeeded. The ZIP was extracted outside the project and its handler imported successfully and returned 401 for missing claims. Live AWS behavior was not tested.
