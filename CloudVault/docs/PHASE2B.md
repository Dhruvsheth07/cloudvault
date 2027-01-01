# Phase 2B • Confirm an upload

Phase 2A still creates PENDING records. After a successful browser PUT, src/upload.js sends an empty POST to /files/{fileId}/complete with the Cognito access token. A 401 triggers one session refresh. The browser never forwards a signed URL, file bytes, owner or key to this route.

src/App.jsx shows “Confirming upload” after S3 accepts the file. Only HTTP success with the matching fileId and status READY shows 100%. Retry confirmation repeats just this POST, including after signing back in on the same page. The pending ID lives in React memory. Reloading, signing out or starting a new valid upload discards it. Failure before S3 accepts the PUT still uses the original upload retry.

## How the handler works

1. lambda/complete-upload/index.mjs reads only API Gateway's verified JWT claims and the UUID path parameter. It checks token_use=access, sub and the existing openid or aws.cognito.signin.user.admin scope. A strongly consistent GetItem uses the sub as userId and the path UUID as fileId. Missing records, foreign owners and unexpected keys all return 404.
2. An owned READY record returns HTTP 200 immediately with fileId and status READY. For PENDING, HeadObject checks cloudvault-media-v1 at users/<sub>/<fileId>. The byte count and declared Content-Type must match the item, and S3 must supply an ETag. This checks metadata only. It does not scan contents or prove the actual file format. ETag is stored as supplied.
3. UpdateItem sets only status, completedAt (UTC) and ETag. Its condition requires PENDING and the same key, size and type. After a conditional conflict, a second consistent read returns success only for an owned READY record. Repeated calls preserve the first timestamp and ETag. S3 and DynamoDB are separate services. Preserve the existing conditional PUT and prevent unrelated writers from replacing objects.
4. Invalid IDs return 400 and invalid claims return 401. An explicit S3 missing-object response or a metadata mismatch returns 409. Without ListBucket, [S3 HeadObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html) can return 403 for missing objects. This is treated as a generic 503 along with other service failures. A missing table setting returns 500. No error exposes SDK details or authorizes a transition.

## Manual deployment in ap-south-1

1. Create a separate Node.js Lambda named complete-upload with a supported Node.js 22 or 24 runtime. Use a Lambda execution role with basic CloudWatch logging. Add the following inline policy after substituting the table owner's account ID. HeadObject uses s3:GetObject. The application exposes no object download endpoint.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:UpdateItem"],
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

2. Under Code → Upload from → .zip file select complete-upload.zip. Set handler to index.handler and Configuration → Environment variables → FILES_TABLE_NAME to CloudVaultFiles. The SDK uses the Lambda region. No AWS keys are needed.
3. In the existing HTTP API create a Lambda proxy integration for complete-upload with payload format 2.0. Attach POST /files/{fileId}/complete. Permit invocation from the intended API, stage, POST method and route only. Do not expose a public function URL or allow untrusted direct invocation.
4. Before publishing, attach the same [JWT authorizer](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-jwt-authorizer.html) and required scopes as POST /upload-url. Keep the Cognito pool issuer https://cognito-idp.ap-south-1.amazonaws.com/<pool-id> and SPA client audience. The route must accept aws.cognito.signin.user.admin for SRP. Keep the existing CORS origin http://localhost:5173, POST, Authorization and Content-Type. Allow unauthenticated preflight only. Check auto-deploy or deploy to the intended stage. Use the existing VITE_API_BASE_URL.
5. After deployment verify one test upload changes PENDING to READY, then repeat confirmation and check completedAt stays unchanged. Verify another account cannot confirm that ID. A failure at POST /upload-url must be resolved separately before this workflow can start.

## Local verification and packaging

From CloudVault in PowerShell, on a fresh checkout run

```powershell
npm.cmd ci
npm.cmd --prefix lambda/upload-url ci
npm.cmd --prefix lambda/complete-upload ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf complete-upload.zip -C lambda/complete-upload index.mjs package.json package-lock.json node_modules
```

All 59 mocked cases passed across src/App.test.jsx and both Lambda index.test.mjs files. Coverage includes ownership, JWT rejection, missing and mismatched objects, database errors, duplicate and competing updates, successful completion and retry without a second PUT. The Vite build succeeded. The extracted ZIP imported index.handler locally. No live AWS requests or deployment were performed.
