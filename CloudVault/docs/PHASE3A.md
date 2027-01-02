# Phase 3A • Background upload confirmation

The existing browser still calls POST /files/{fileId}/complete after a successful PUT. A second path now handles uploads when the tab closes or that request fails. The private bucket sends ObjectCreated notifications under users/ directly to CloudVaultUploadQueue. Lambda polls this standard queue and invokes the worker. No new HTTP route, frontend change or SNS topic is needed.

## What the worker does

- lambda/upload-worker/index.mjs consumes SQS records. Each body contains a direct [S3 notification](https://docs.aws.amazon.com/AmazonS3/latest/userguide/notification-content-structure.html). The worker acknowledges s3:TestEvent without calling AWS. It accepts ObjectCreated Put, Post, Copy and CompleteMultipartUpload from cloudvault-media-v1 in ap-south-1. It decodes form-encoded keys once, including plus signs for spaces. Only three path segments matching users/<Cognito sub>/<file UUID> qualify. The subject uses the same 36-character hex/hyphen check as list-files. UUID version and variant rules apply only to file IDs.
- This worker receives no browser JWT. Restrict queue publishing to the expected bucket and account. A key is only a lookup hint. A consistent GetItem must find the matching userId, fileId and exact s3Key. A missing row, including after deletion, or a matching READY row needs no work. No item is inserted.
- For PENDING, HeadObject reads current object metadata. Length and declared Content-Type must match DynamoDB. The worker requires a nonempty ETag and compares it with the notification and existing metadata when supplied, allowing different surrounding quotes. It checks notification size and version ID when present. It stores the ETag as returned by S3.
- UpdateItem sets only status, completedAt and ETag. Its condition requires the same PENDING status, key, size and content type as the browser confirmation handler. Missing rows cannot satisfy this condition. On a conditional conflict a second consistent read treats READY or absence as success. Remaining PENDING or inconsistent metadata triggers retry.
- DynamoDB and S3 do not share a transaction. The HEAD check observes a point in time. The design relies on unique server-generated keys, the existing conditional PUT and restricted bucket writes. Metadata verification does not inspect bytes, detect malware or establish a file's true type. ETags are opaque and are not universally MD5 checksums. The worker does not audit files that the browser already confirmed.

## Delivery, retries and logs

Standard SQS and S3 can deliver duplicates and events out of order. The browser and worker may both read PENDING before either writes. The conditional update protects the first completion time. After deletion, a delayed event cannot restore the metadata.

Lambda returns batchItemFailures containing only failed SQS message IDs. The unit of retry is one SQS message. When a body contains several S3 records the worker attempts every record and retries the whole message if any failed. Already completed siblings are safe to replay. A missing SQS identifier makes the invocation fail because no safe partial response is possible.

Unrelated sources, event types, regions, buckets and keys outside the expected layout are ignored. Broken JSON, malformed notification envelopes, invalid URL escapes, inconsistent metadata, failed verification and AWS errors request retries. With the configured redrive policy, persistent failures reach CloudVaultUploadDLQ after the maximum receive count of five. Inspect the cause before redrive. Avoid manually polling the main queue during validation because receiving a message changes its receive count and visibility.

Application logs contain only fixed outcome labels such as confirmed, already_ready, missing, test_ignored, unrelated_ignored and retry_requested. No raw errors, notification bodies, keys, IDs or credentials are logged. Monitor retry_requested, queue age and DLQ depth as well as Lambda errors. A partial failure response can be a successful Lambda invocation.

## Manual setup for the prepared resources

1. In Mumbai, use the separate worker role and a supported Node.js runtime such as Node.js 22. Upload upload-worker.zip to the worker function, set handler index.handler, timeout 20 seconds and FILES_TABLE_NAME=CloudVaultFiles. The SDK uses the Lambda region. The worker package has its own DynamoDB and S3 dependencies. Lambda manages SQS polling and acknowledgement.
2. Verify the role has basic CloudWatch logging, sqs:ReceiveMessage, sqs:DeleteMessage and sqs:GetQueueAttributes on CloudVaultUploadQueue, dynamodb:GetItem and dynamodb:UpdateItem on CloudVaultFiles, and s3:GetObject on cloudvault-media-v1/users/* for HeadObject. Check kms:Decrypt if required for a customer-managed queue key. Do not grant bucket writes, table deletes or public invocation.
3. Verify the existing S3 ObjectCreated notification has prefix users/ and targets the main standard queue. Restrict its SendMessage policy to S3 with the bucket ARN and source account. Verify the queue's visibility timeout is 120 seconds, maxReceiveCount is 5 and the redrive target is CloudVaultUploadDLQ. The zero batching window keeps the [recommended six-times timeout](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html) within 120 seconds.
4. In Lambda → worker → Configuration → Triggers, check for an existing mapping to avoid duplicates. For a new mapping choose Add trigger → SQS → CloudVaultUploadQueue. Set batch size 1 and batch window 0 seconds. Leave the trigger disabled initially. Select **Report batch item failures** if offered and save.
5. Verify FunctionResponseTypes contains **ReportBatchItemFailures** before enabling polling. If the console omits this option, the owner can use the mapping UUID and these AWS CLI commands in PowerShell. Replace MAPPING_UUID with the main queue mapping's UUID. Do not attach the DLQ as a trigger.

```powershell
aws lambda update-event-source-mapping --region ap-south-1 --uuid MAPPING_UUID --function-response-types ReportBatchItemFailures
aws lambda get-event-source-mapping --region ap-south-1 --uuid MAPPING_UUID --query "{State:State,BatchSize:BatchSize,Window:MaximumBatchingWindowInSeconds,Responses:FunctionResponseTypes}"
```

6. After the update finishes, verify the mapping shows the expected settings and enable the trigger in Lambda. Without [partial batch reporting](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html), a normal return can acknowledge messages that should retry.

## Safe manual test without browser completion

Use a test account and a small, uniquely named, nonsensitive text file. Prefer a quiet test environment. Do not disable the authorizer, change production code, inject messages into the live queue or share network captures.

1. After setup, open the app with browser developer tools. In Network request blocking add only the pattern `*/files/*/complete*` and enable it. Keep developer tools open. Do not block POST /upload-url, the S3 PUT or GET /files.
2. Upload the test file once. Verify the PUT succeeded and the completion POST was blocked locally. Do not click Retry confirmation. The current UI may show a confirmation error even when the worker succeeds. It does not poll DynamoDB.
3. Check the worker log for confirmed during the test window. In DynamoDB verify the test account's exact file record is READY with completedAt and ETag. The intermediate PENDING state can be too brief to observe. Reload My Files and page through results if necessary. The unique test file should appear. A blocked POST plus a READY row distinguishes background processing from a browser confirmation.
4. Remove the blocking rule immediately after the test, even if it failed. If the row stays PENDING, check the mapping, IAM, notification prefix, worker outcomes and DLQ. Once blocking is removed the existing browser retry can finish confirmation if the tab still has the file ID. Do not upload the same bytes again just to retry.

## Local checks and packaging

With earlier dependencies installed, run from CloudVault in PowerShell

```powershell
npm.cmd --prefix lambda/upload-worker ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf upload-worker.zip -C lambda/upload-worker index.mjs package.json package-lock.json node_modules
```

All 149 mocked tests passed, including 27 worker cases in lambda/upload-worker/index.test.mjs. The Vite production build succeeded. No AWS configuration, queue delivery or live upload was tested.
