import { SNSClient, PublishCommand } from '@aws-sdk/client-sns'

const sns = new SNSClient({})

export async function handler(event) {
  const streamArn = process.env.FILES_STREAM_ARN
  const topicArn = process.env.NOTIFICATION_TOPIC_ARN
  if (!streamArn?.trim() || !topicArn?.trim()) {
    throw new Error('notifier_configuration_missing')
  }
  if (!Array.isArray(event?.Records)) throw new Error('invalid_stream_event')

  for (const record of event.Records) {
    const checks = {
      eventSourceMatch: record?.eventSource === 'aws:dynamodb',
      eventNameMatch: record?.eventName === 'MODIFY',
      streamArnMatch: record?.eventSourceARN === streamArn,
      oldStatusMatch: record?.dynamodb?.OldImage?.status?.S === 'PENDING',
      newStatusMatch: record?.dynamodb?.NewImage?.status?.S === 'READY'
    }
    console.info(checks)
    if (!Object.values(checks).every(Boolean)) {
      console.info('notification_ignored')
      continue
    }

    // This topic is shared. Never include stream data or SDK error details.
    try {
      await sns.send(new PublishCommand({
        TopicArn: topicArn,
        Subject: 'CloudVault upload confirmed',
        Message: 'A file upload was successfully confirmed in CloudVault.'
      }))
    } catch {
      throw new Error('notification_publish_failed')
    }
    console.info('notification_published')
  }
}
