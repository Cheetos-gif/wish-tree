// Builds the demo data requests for `aws dynamodb batch-write-item`. Sample data only: no real
// children, letters, NGOs or donors. The pictures in scripts/demo-images are drawings of a
// letter with the name already blacked out, made for this demo.
//
//   WISHES_TABLE=... NGOS_TABLE=... CDN_URL=https://xxxx.cloudfront.net \
//     node scripts/demo-wishes.mjs <outDir>
//
// Writes <outDir>/ngos.json, <outDir>/wishes.json and <outDir>/uploads.tsv
// (bucket kind, local file, key). Called by scripts/seed-demo.sh (AWS) and scripts/local-init.mjs
// (the offline Compose stack).
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name}`);
  return v;
};
const outDir = process.argv[2];
if (!outDir) throw new Error('usage: node scripts/demo-wishes.mjs <outDir>');
const wishesTable = env('WISHES_TABLE');
const ngosTable = env('NGOS_TABLE');
const cdnUrl = env('CDN_URL').replace(/\/+$/, '');

// The demo donor who "claimed" the claimed wishes. To try claiming, sign up as a donor and
// claim an Open wish; it then shows in your own My wishes.
const DEMO_DONOR = 'demo-donor-0000';

// ngo, status, picture, city, age, wish text, gift idea, price (INR)
const WISHES = [
  [
    'demo-ngo-1',
    'PendingReview',
    'letter-1-star',
    'Siliguri',
    9,
    'I want a big box of colours so I can paint the hills near our school.',
    'Watercolour paint set',
    450,
  ],
  [
    'demo-ngo-1',
    'PendingReview',
    'letter-2-ball',
    'Siliguri',
    11,
    'मुझे एक फुटबॉल चाहिए ताकि मैं अपने दोस्तों के साथ खेल सकूँ।',
    'Football (size 4)',
    600,
  ],
  [
    'demo-ngo-1',
    'Open',
    'letter-5-pencils',
    'Siliguri',
    8,
    'I like drawing birds. I would like colour pencils of my own.',
    'Set of 24 colour pencils',
    300,
  ],
  [
    'demo-ngo-1',
    'Claimed',
    'letter-4-book',
    'Siliguri',
    10,
    'I want a storybook with pictures about space and planets.',
    'Illustrated space storybook',
    350,
  ],
  [
    'demo-ngo-1',
    'Delivered',
    'letter-6-cycle',
    'Siliguri',
    12,
    'My school is far. A cycle would help me reach on time.',
    'Bicycle (20 inch)',
    4800,
  ],
  [
    'demo-ngo-2',
    'Open',
    'letter-3-kite',
    'Kolkata',
    12,
    'Winter is kite season. I want a kite and a spool to fly with my brother.',
    'Kite with spool',
    250,
  ],
  [
    'demo-ngo-2',
    'Open',
    'letter-6-cycle',
    'Kolkata',
    13,
    'I walk a long way to school every day. I wish for a cycle.',
    'Bicycle (24 inch)',
    5200,
  ],
  [
    'demo-ngo-2',
    'Open',
    'letter-1-star',
    'Kolkata',
    6,
    'I want a soft toy to keep with me at night.',
    'Soft toy elephant',
    550,
  ],
  [
    'demo-ngo-2',
    'GiftReceived',
    'letter-2-ball',
    'Kolkata',
    7,
    'I want a warm sweater for the cold mornings.',
    'Woollen sweater',
    700,
  ],
  [
    'demo-ngo-2',
    'Rejected',
    'letter-3-kite',
    'Kolkata',
    null,
    'The photo was too blurry to read.',
    null,
    null,
  ],
  [
    'demo-ngo-3',
    'Open',
    'letter-4-book',
    'Bengaluru',
    9,
    'मुझे कहानियों की किताबें पढ़ना बहुत पसंद है।',
    'Hindi storybook set',
    800,
  ],
  [
    'demo-ngo-3',
    'Open',
    'letter-5-pencils',
    'Bengaluru',
    14,
    'I want a cricket bat to play with my team after school.',
    'Cricket bat (size 5)',
    950,
  ],
];

const S = (v) => ({ S: String(v) });
const N = (v) => ({ N: String(v) });
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const after = ['Claimed', 'GiftReceived', 'Delivered'];

const uploads = [];
const items = WISHES.map(([ngoId, status, pic, city, age, text, gift, price], i) => {
  const n = String(i + 1).padStart(2, '0');
  const wishId = `demo-wish-${n}`;
  // "demo-" upload ids: the real pipeline must ignore these keys (see pipeline.ts).
  const letterKey = `letters/${ngoId}/demo-${n}.png`;
  const redactedKey = `wishes/demo-${n}.png`;
  const item = {
    wishId: S(wishId),
    ngoId: S(ngoId),
    status: S(status),
    city: S(city),
    wishText: S(text),
    originalImageKey: S(letterKey),
    createdAt: S(ago(14 - i)),
    updatedAt: S(ago(Math.max(0, 7 - i))),
  };
  if (age !== null) item.childAge = N(age);
  if (gift !== null) item.giftIdea = S(gift);
  if (price !== null) item.giftPrice = N(price);
  if (status !== 'Rejected') {
    // A rejected letter's original is deleted and it never gets a public picture.
    uploads.push(['letters', `${pic}.png`, letterKey]);
    uploads.push(['redacted', `${pic}.png`, redactedKey]);
    item.redactedImageUrl = S(`${cdnUrl}/${redactedKey}`);
  } else {
    item.rejectReason = S('unreadable');
  }
  if (after.includes(status)) {
    item.donorId = S(DEMO_DONOR);
    item.claimedAt = S(ago(5));
  }
  if (status === 'GiftReceived' || status === 'Delivered') item.giftReceivedAt = S(ago(3));
  if (status === 'Delivered') {
    const notePath = `thank-you/${wishId}/demo-note.png`;
    uploads.push(['redacted', 'thank-you-note.png', notePath]);
    item.thankYouNoteUrl = S(`${cdnUrl}/${notePath}`);
    item.deliveredAt = S(ago(1));
  }
  return { PutRequest: { Item: item } };
});
if (items.length > 25) throw new Error('batch-write-item takes at most 25 items');

const ngos = JSON.parse(readFileSync(path.join(here, 'demo-ngos.json'), 'utf8')).NGOs;
writeFileSync(path.join(outDir, 'ngos.json'), JSON.stringify({ [ngosTable]: ngos }));
writeFileSync(path.join(outDir, 'wishes.json'), JSON.stringify({ [wishesTable]: items }));
writeFileSync(path.join(outDir, 'uploads.tsv'), uploads.map((u) => u.join('\t')).join('\n') + '\n');
console.log(`${ngos.length} NGOs, ${items.length} wishes, ${uploads.length} pictures`);
