# Phase 3B • Upload confirmation email

The browser completion handler and SQS worker already conditionally change CloudVaultFiles from PENDING to READY. Either can produce the stream event. The notifier observes the committed change independently. Email failure does not roll back confirmation. No frontend, API route or existing handler changes are needed.

## Delivery and privacy

lambda/upload-notifier/index.mjs uses its own AWS SDK v3 SNS package. It requires both environment variables and compares eventSourceARN with the full configured stream ARN, including its timestamp. It requires aws:dynamodb, MODIFY, OldImage.status.S equal to PENDING and NewImage.status.S equal to READY. It ignores other streams, inserts, removes, missing images and unrelated updates.

Each matching record triggers one awaited PublishCommand to CloudVaultUploadNotifications. Every confirmed subscriber to this shared test/admin topic can receive the same email. The app does not look up or select individual recipients.

- Subject — CloudVault upload confirmed
- Message — A file upload was successfully confirmed in CloudVault.

No record data is included in the publish request. Application logs contain fixed labels only. notification_published means SNS accepted the publish request. It does not confirm inbox delivery. notification_ignored indicates a skipped record. Configuration, envelope and publish failures throw fixed errors without forwarding raw exceptions.

**Delivery is at least once.** A retry after an ambiguous publish result or a duplicate stream delivery can generate duplicate emails. There is no deduplication store. Batch size 1 limits retries to one record. With three configured retries, a persistent function failure can exhaust the retry budget and the notification can be lost. Monitor function errors, iterator age and throttling. Do not enable event payload logging or copy stream images into logs.

## Manual setup in ap-south-1

1. Open the prepared notifier Lambda. Under Code → Upload from → .zip file select upload-notifier.zip. Set the handler to index.handler. Verify the Node.js runtime supports the bundled SDK and the timeout is 10 seconds.
2. Under Configuration → Environment variables, compare FILES_STREAM_ARN to the current CloudVaultFiles stream ARN shown in DynamoDB → Tables → CloudVaultFiles → Exports and streams. Verify NEW_AND_OLD_IMAGES. Re-enabling a stream can change its ARN. Check NOTIFICATION_TOPIC_ARN against the full standard SNS topic ARN and verify the test/admin email subscription is confirmed. Keep these settings out of Vite.
3. Verify the prepared execution role can read the stream, publish to the intended topic and write basic CloudWatch logs. Keep invocation restricted to the intended mapping. Event fields alone do not authenticate arbitrary direct invocations.
4. Check for a preexisting mapping to avoid double delivery. In Lambda → notifier → Add trigger choose DynamoDB and the CloudVaultFiles stream. Set **batch size 1**, batching window 0 seconds, **starting position LATEST** and **retry attempts 3** (MaximumRetryAttempts). Leave partial batch responses off. This handler throws on failure. If the console omits retry settings, configure the disabled mapping before enabling it using the mapping UUID with the owner's AWS CLI:

```powershell
aws lambda update-event-source-mapping --region ap-south-1 --uuid MAPPING_UUID --maximum-retry-attempts 3 --batch-size 1
```

5. Where supported, add the following single [DynamoDB filter pattern](https://docs.aws.amazon.com/lambda/latest/dg/with-ddb-filtering.html) in the trigger's filter criteria. Both image checks must match in the same pattern. The handler always repeats the checks and validates the source and event type.

```json
{
  "dynamodb": {
    "OldImage": { "status": { "S": ["PENDING"] } },
    "NewImage": { "status": { "S": ["READY"] } }
  }
}
```

6. Enable the mapping and wait for it to become active before testing. [LATEST can miss events during setup or updates](https://docs.aws.amazon.com/lambda/latest/dg/with-ddb.html) and does not backfill earlier uploads. Verify the [mapping parameters](https://docs.aws.amazon.com/lambda/latest/dg/services-ddb-params.html), including MaximumRetryAttempts. Do not send a synthetic matching event to the live function unless all subscribers expect a real email.
7. For an authorized live check, coordinate with subscribers and use a single nonsensitive test upload after activation. Verify READY, the fixed published label and the generic email. Retrying browser confirmation on a READY row should not cause another status transition. Duplicate deliveries remain possible.

## Local verification and packaging

From CloudVault with earlier dependencies installed, run in PowerShell with the temporary Phase 3A test mode disabled.

```powershell
npm.cmd --prefix lambda/upload-notifier ci
npm.cmd test
npm.cmd run build
tar.exe -a -cf upload-notifier.zip -C lambda/upload-notifier index.mjs package.json package-lock.json node_modules
```

All 168 tests passed, including 19 notifier tests in lambda/upload-notifier/index.test.mjs. Vite built successfully. Mocked SNS tests cover awaited publishing, exact message fields, event filtering, missing configuration, failure propagation and duplicates. No live SNS publish, email or AWS configuration change was performed.
