import type { S3Handler } from 'aws-lambda';

// TODO: for each uploaded letter (private bucket, letters/ prefix):
//   1. Textract: read the handwriting.
//   2. Bedrock: extract wish, age, gift idea; redact names.
//   3. Rekognition: blur faces, write the redacted image to the public bucket.
//   4. Put a Wish item in DynamoDB with status PendingReview.
export const handler: S3Handler = async (event) => {
  console.log(
    'pipeline: not implemented',
    JSON.stringify(event.Records.map((r) => r.s3.object.key)),
  );
};
