import type { S3Handler } from 'aws-lambda';

// Stub: the AI pipeline is a teammate's scope. Contract with the API:
//
// letters/{ngoId}/{uploadId}.{jpg|png} (private bucket): a child's letter.
//   1. Read the letter with Bedrock vision: it reads Hindi and English handwriting.
//      Textract is deliberately not used; see issue #12 and the README.
//   2. Bedrock: extract wish, age, gift idea and price; redact names.
//   3. Rekognition: blur faces, write the redacted image to the public bucket.
//   4. Put a Wish item in DynamoDB: status PendingReview, ngoId from the key,
//      originalImageKey = the key above, redactedImageUrl = CDN_URL + "/" + redacted key.
//
//   Skip keys whose upload id starts with "demo-": scripts/seed-demo.sh writes those
//   together with their finished Wish items.
//
// thank-you/{ngoId}/{wishId}/{uploadId}.{jpg|png} (private bucket): a thank-you note.
//   Redact it the same way (names, faces) and write the result to the public bucket at
//   thank-you/{wishId}/{uploadId}.{same ext}. Nothing else: the NGO then marks the wish
//   Delivered with that path, and the API checks it exists before emailing the donor.
export const handler: S3Handler = async (event) => {
  console.log(
    'pipeline: not implemented',
    JSON.stringify(event.Records.map((r) => r.s3.object.key)),
  );
};
