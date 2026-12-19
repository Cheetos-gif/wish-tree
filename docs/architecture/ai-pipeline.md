# The AI pipeline

> **In short:** when NGO staff upload a letter photo, one function reads it with Amazon Bedrock, blurs faces with Amazon Rekognition, and saves a wish that waits for review. It is a helper for NGO staff, not a decision maker: staff check every wish.
>
> **Next:** [data and privacy](data-and-privacy.md) · [the API](api.md)

[Back to the docs index](../README.md) · [Architecture overview](overview.md)

Owner: @RK-NerdyBirdy. Code: `backend/src/handlers/pipeline.ts` and `backend/src/handlers/pipeline/` (Node.js, TypeScript).

## What it does

The function runs each time a photo lands in the private letters bucket.

1. **It checks the file name.** It accepts `letters/...` and `thank-you/...` keys with a JPEG or PNG ending. It skips upload ids that start with `demo-` and any other key.
2. **It reads the letter** (letters only). It sends the photo to a Bedrock model that can see images. The model reads Hindi (Devanagari), Hinglish, English or mixed handwriting. It returns:
   - the wish text, rewritten for donors, with all private details removed,
   - the child's age (0 to 18), if the letter says it,
   - a gift idea and a rough price in rupees, if it can tell,
   - the language, and the kinds of private detail it found (names, school, address, phone, email).

   A Hindi letter keeps its wish in Hindi. Bedrock calls are tried again on throttling and server errors.

3. **It blurs faces** (letters and thank-you notes). Rekognition finds faces, and the function blurs each one with a margin. It writes the copy to the redacted bucket.
4. **It saves the wish** (letters only). It writes a new wish in `PendingReview`, with the NGO's city. The wish id comes from the upload id, so a retry never makes a second wish.

The same steps for one letter, as a sequence:

```mermaid
sequenceDiagram
    actor Staff as NGO staff
    participant S3L as S3 letters (private)
    participant P as AI pipeline
    participant B as Bedrock
    participant R as Rekognition
    participant S3R as S3 redacted
    participant DB as DynamoDB
    Staff->>S3L: upload the letter photo
    S3L->>P: new photo
    par read the letter
        P->>B: photo and instructions
        B-->>P: wish text without names, age, gift idea, price
    and blur faces
        P->>R: photo
        R-->>P: face positions
    end
    P->>S3R: copy with faces blurred
    P->>DB: new wish, PendingReview
    Note over Staff,DB: NGO staff then check the wish against the original letter
```

Settings: `BEDROCK_MODEL_ID` and `BEDROCK_REGION` ([deploy](../operations/deploy.md)). The function has a 2-minute timeout and 512 MB of memory. Textract is not used: it is not available on the AWS Free plan, and Bedrock reads Hindi anyway ([AWS account limits](../operations/aws-account.md)).

## The Gemini fallback

Bedrock can refuse every call on a new AWS account until AWS authorizes it ([Bedrock says "Operation not allowed"](../operations/aws-account.md#bedrock-says-operation-not-allowed), issue #36). For that case the pipeline can read the letter with Google's Gemini API instead.

- **It runs only when Bedrock fails**, after the Bedrock retries, and only when the SSM SecureString `/wish-tree/<stage>/gemini-api-key` exists. Without the parameter it is off, and the letter goes to manual entry as before. The function reads the key from SSM only after a Bedrock failure, and keeps it in memory for 5 minutes, so creating or deleting the parameter turns the fallback on or off without a deploy.
- **It sends the letter photo outside AWS**, to Google. Use it only with sample letters. Keep the parameter deleted for real children's data.
- **The model** is `gemini-3.6-flash`, with the same prompt and the same checks on the answer as Bedrock. Set `GEMINI_MODEL_ID` on the function to use another.
- **How long it waits.** A normal answer takes a few seconds, but Gemini sometimes holds one request far longer. If the first request has not answered after 12 seconds, a second, identical request starts and the first keeps running; whichever answers first is used and the other is cancelled. A third request can follow at 24 seconds, or after a quick retry when Google answers 429, 500, 503 or 504 or the network fails. Each request may take up to 45 seconds, and the whole read stops after 80 seconds, inside the function's 2-minute limit. The log records `elapsedMs` and the request number, so the real timings show in CloudWatch. A slow first request can mean Google bills two requests for one letter.
- **Nothing private is logged.** The key goes in a request header, never in the URL or a log. The log records only the model, the HTTP status and Google's error status, never the answer.
- **Permissions:** `ssm:GetParameter` on that one parameter. The parameter uses the AWS managed key `aws/ssm`, whose key policy allows SSM use, so there is no `kms:Decrypt` grant.

Turn it on for a stage (the value goes in by prompt, not on the command line history):

```bash
aws ssm put-parameter --type SecureString --name /wish-tree/dev/gemini-api-key --value "$(read -rs k; echo "$k")"
```

Turn it off: `aws ssm delete-parameter --name /wish-tree/dev/gemini-api-key`.

## Its limits

- **It can be wrong.** The AI can misread handwriting, miss a name or guess a price badly. NGO staff compare every wish with the original letter and fix it before they publish.
- **It does not hide writing in the photo.** It blurs faces only. A name written on the letter stays visible in the redacted photo, so staff must check the picture too ([data and privacy](data-and-privacy.md#redaction)).
- **It does not run locally.** The offline stack has no AI step ([the offline local stack](../development/local-stack.md#the-ai-step-does-not-run-locally)).
- **The price is a guess.** It is a rough retail estimate for India. Staff can change it.

## When something fails

- **The AI cannot read the letter.** After the Bedrock retries above, and the Gemini fallback when it is on, the function still blurs the faces and saves the wish in `PendingReview`, with an empty wish text. The review page shows a notice ("The computer could not read this letter..."), and NGO staff read the original and type the wish. The API refuses to publish a wish with no text. The log records only the error name and code, never the message.
- **Any other step fails** (reading the file, blurring faces, saving). Lambda runs the event again twice. After that the event goes to the `PipelineDlq` queue, which keeps it for 14 days, and the CloudWatch alarm `PipelineDlqAlarm` goes off at the first message. The alarm publishes to the SNS topic `PipelineAlertTopic`, which emails `BUDGET_ALERT_EMAIL`; the recipient must confirm the subscription once, or no email arrives. That letter has no wish. The upload page tells NGO staff to upload it again, or tell the Wish Tree team, if it has not appeared after 10 minutes.

## Contracts with the API

- Uploads land at `letters/{ngoId}/{uploadId}.{jpg|png}` in the private letters bucket. The pipeline creates the wish in `PendingReview` with that `ngoId`.
- Thank-you notes go through the same private bucket: `POST /upload-url` with `purpose: thankYou` and the `wishId` returns a form for `thank-you/{ngoId}/{wishId}/{uploadId}.{ext}` and the path where the pipeline must write the redacted copy (`thank-you/{wishId}/{uploadId}.{ext}` in the redacted bucket). The NGO passes that path as `thankYouNotePath` when marking the wish `Delivered`. If the redacted copy is not there yet, the API answers `409 note_not_ready` and changes nothing; the web app then offers to mark it delivered without the note.
- Keys whose upload id starts with `demo-` come from `scripts/seed-demo.sh`, which writes their wishes itself. The pipeline must skip them.
- The contract lives in the code: the handler in `backend/src/handlers/pipeline.ts`, key parsing in `pipeline/keys.ts` and the types in `pipeline/types.ts`.
- Pipeline permissions are explicit: read `letters/*`, write the redacted bucket, `PutItem` on `Wishes`, `GetItem` on `NGOs`, Rekognition, `InvokeModel` on the one Bedrock model, `GetParameter` on the Gemini key parameter, and `SendMessage` to its own dead-letter queue. If the pipeline needs more, add the exact action in the stack.

**Next:** [data and privacy](data-and-privacy.md)
