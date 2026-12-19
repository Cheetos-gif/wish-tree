import { Readable } from 'node:stream';
import type { ConverseCommand, ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import type {
  DetectFacesCommand,
  DetectFacesCommandOutput,
  FaceDetail,
} from '@aws-sdk/client-rekognition';
import {
  GetObjectCommand,
  type GetObjectCommandOutput,
  PutObjectCommand,
  type PutObjectCommandOutput,
} from '@aws-sdk/client-s3';
import {
  GetCommand,
  type GetCommandOutput,
  PutCommand,
  type PutCommandOutput,
} from '@aws-sdk/lib-dynamodb';
import type { NGO } from '@wish-tree/shared';
import type { Context, S3Event, S3EventRecord } from 'aws-lambda';
import jpegJs from 'jpeg-js';
import { PNG } from 'pngjs';
import type {
  BedrockLikeClient,
  DynamoDocLikeClient,
  PipelineConfig,
  RekognitionLikeClient,
  S3LikeClient,
} from '../types';

export type RgbaColor = readonly [number, number, number, number];

export function createRgbaBuffer(width: number, height: number, fill: RgbaColor): Buffer {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    const offset = i * 4;
    buf[offset] = fill[0];
    buf[offset + 1] = fill[1];
    buf[offset + 2] = fill[2];
    buf[offset + 3] = fill[3];
  }
  return buf;
}

export function paintRect(
  data: Buffer,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RgbaColor,
): void {
  const height = Math.floor(data.length / (width * 4));
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(width, Math.floor(x1));
  const ey = Math.min(height, Math.floor(y1));

  for (let y = sy; y < ey; y += 1) {
    for (let x = sx; x < ex; x += 1) {
      const idx = (y * width + x) * 4;
      data[idx] = color[0];
      data[idx + 1] = color[1];
      data[idx + 2] = color[2];
      data[idx + 3] = color[3];
    }
  }
}

export function paintHighContrastPattern(
  data: Buffer,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  colorA: RgbaColor = [255, 255, 255, 255],
  colorB: RgbaColor = [0, 0, 0, 255],
  stripeWidth = 2,
): void {
  const height = Math.floor(data.length / (width * 4));
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(width, Math.floor(x1));
  const ey = Math.min(height, Math.floor(y1));

  for (let y = sy; y < ey; y += 1) {
    for (let x = sx; x < ex; x += 1) {
      const useA = (Math.floor(x / stripeWidth) + Math.floor(y / stripeWidth)) % 2 === 0;
      const c = useA ? colorA : colorB;
      const idx = (y * width + x) * 4;
      data[idx] = c[0];
      data[idx + 1] = c[1];
      data[idx + 2] = c[2];
      data[idx + 3] = c[3];
    }
  }
}

export function getPixel(data: Uint8Array, width: number, x: number, y: number): RgbaColor {
  const idx = (y * width + x) * 4;
  return [data[idx] ?? 0, data[idx + 1] ?? 0, data[idx + 2] ?? 0, data[idx + 3] ?? 0];
}

export function lumaStdDevInRect(
  data: Uint8Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const values: number[] = [];
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * width + x) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      values.push(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  if (values.length === 0) return 0;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/**
 * Transforms an upright RGBA image (uprightWidth x uprightHeight) into raw coded pixels
 * (codedWidth = uprightHeight, codedHeight = uprightWidth) such that applying EXIF Orientation 6
 * (rotate 90 deg CW) restores the original upright image.
 */
export function encodeUprightAsOrientation6Raw(
  uprightData: Buffer,
  uprightWidth: number,
  uprightHeight: number,
): { data: Buffer; width: number; height: number } {
  const codedWidth = uprightHeight;
  const codedHeight = uprightWidth;
  const out = Buffer.alloc(codedWidth * codedHeight * 4);

  for (let uy = 0; uy < uprightHeight; uy += 1) {
    for (let ux = 0; ux < uprightWidth; ux += 1) {
      const cx = uy;
      const cy = uprightWidth - 1 - ux;
      const srcIdx = (uy * uprightWidth + ux) * 4;
      const dstIdx = (cy * codedWidth + cx) * 4;
      out[dstIdx] = uprightData[srcIdx] ?? 0;
      out[dstIdx + 1] = uprightData[srcIdx + 1] ?? 0;
      out[dstIdx + 2] = uprightData[srcIdx + 2] ?? 0;
      out[dstIdx + 3] = uprightData[srcIdx + 3] ?? 255;
    }
  }

  return { data: out, width: codedWidth, height: codedHeight };
}

export function encodeJpeg(width: number, height: number, rgba: Buffer, quality = 95): Buffer {
  return jpegJs.encode({ width, height, data: rgba }, quality).data;
}

export function injectExifOrientation(
  jpegBuffer: Buffer,
  orientation: number,
  byteOrder: 'MM' | 'II' = 'MM',
): Buffer {
  if (jpegBuffer.length < 2 || jpegBuffer[0] !== 0xff || jpegBuffer[1] !== 0xd8) {
    throw new Error('Expected JPEG starting with SOI (FF D8)');
  }

  // APP1 payload: "Exif\0\0" (6) + TIFF header (8) + IFD0 count (2) + 1 entry (12) + next IFD (4) = 32 bytes
  const payload = Buffer.alloc(32);
  payload.write('Exif', 0, 'ascii');
  payload[4] = 0;
  payload[5] = 0;

  const tiffStart = 6;
  const littleEndian = byteOrder === 'II';
  payload.write(byteOrder, tiffStart, 'ascii');

  const writeU16 = (val: number, offset: number): void => {
    if (littleEndian) {
      payload.writeUInt16LE(val, offset);
    } else {
      payload.writeUInt16BE(val, offset);
    }
  };
  const writeU32 = (val: number, offset: number): void => {
    if (littleEndian) {
      payload.writeUInt32LE(val, offset);
    } else {
      payload.writeUInt32BE(val, offset);
    }
  };

  writeU16(0x002a, tiffStart + 2); // TIFF magic
  writeU32(8, tiffStart + 4); // IFD0 offset from TIFF header start

  const ifdStart = tiffStart + 8;
  writeU16(1, ifdStart); // 1 directory entry
  writeU16(0x0112, ifdStart + 2); // Orientation tag
  writeU16(3, ifdStart + 4); // SHORT type
  writeU32(1, ifdStart + 6); // count = 1
  writeU16(orientation, ifdStart + 10); // inline SHORT value
  writeU32(0, ifdStart + 14); // next IFD offset = 0

  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(payload.length + 2, 2);

  return Buffer.concat([jpegBuffer.subarray(0, 2), app1Header, payload, jpegBuffer.subarray(2)]);
}

export function hasJpegApp1(jpegBuffer: Buffer): boolean {
  if (jpegBuffer.length < 4 || jpegBuffer[0] !== 0xff || jpegBuffer[1] !== 0xd8) {
    return false;
  }
  let offset = 2;
  while (offset + 4 <= jpegBuffer.length) {
    if (jpegBuffer[offset] !== 0xff) break;
    const marker = jpegBuffer[offset + 1] ?? 0;
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = jpegBuffer.readUInt16BE(offset + 2);
    if (marker === 0xe1) return true;
    if (segLen < 2) break;
    offset += 2 + segLen;
  }
  return false;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    c = (CRC32_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodePngWithText(
  width: number,
  height: number,
  rgba: Buffer,
  textChunks?: Readonly<Record<string, string>>,
): Buffer {
  const png = new PNG({ width, height });
  rgba.copy(png.data);
  const basePng = PNG.sync.write(png);

  if (!textChunks || Object.keys(textChunks).length === 0) {
    return basePng;
  }

  // Insert tEXt chunks right before the trailing 12-byte IEND chunk.
  const iendStart = basePng.length - 12;
  const extraChunks = Object.entries(textChunks).map(([key, value]) =>
    makePngChunk('tEXt', Buffer.from(`${key}\0${value}`, 'latin1')),
  );

  return Buffer.concat([
    basePng.subarray(0, iendStart),
    ...extraChunks,
    basePng.subarray(iendStart),
  ]);
}

export function hasPngMetadataChunks(pngBuffer: Buffer): boolean {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(pngSig)) {
    return false;
  }
  const metadataTypes = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf']);
  let offset = 8;
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    if (metadataTypes.has(type)) return true;
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  return false;
}

export function createOversizedJpegHeaderBuffer(width: number, height: number): Buffer {
  const tiny = encodeJpeg(16, 16, createRgbaBuffer(16, 16, [120, 140, 160, 255]));
  const copy = Buffer.from(tiny);
  let offset = 2;
  while (offset + 9 < copy.length) {
    if (copy[offset] !== 0xff) break;
    const marker = copy[offset + 1] ?? 0;
    if (marker === 0xc0 || marker === 0xc2) {
      copy.writeUInt16BE(height, offset + 5);
      copy.writeUInt16BE(width, offset + 7);
      return copy;
    }
    const segLen = copy.readUInt16BE(offset + 2);
    if (segLen < 2) break;
    offset += 2 + segLen;
  }
  throw new Error('Could not find SOF marker in generated JPEG');
}

export interface CaptureSinkResult {
  sink: {
    log: (line: string) => void;
    error: (line: string) => void;
  };
  logLines: string[];
  errorLines: string[];
  allLines: string[];
  parseAllJson: () => Array<Record<string, unknown>>;
}

export function createCaptureSink(): CaptureSinkResult {
  const logLines: string[] = [];
  const errorLines: string[] = [];
  const allLines: string[] = [];

  return {
    sink: {
      log(line: string): void {
        logLines.push(line);
        allLines.push(line);
      },
      error(line: string): void {
        errorLines.push(line);
        allLines.push(line);
      },
    },
    logLines,
    errorLines,
    allLines,
    parseAllJson(): Array<Record<string, unknown>> {
      return allLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

function toS3StreamBody(buf: Buffer): NonNullable<GetObjectCommandOutput['Body']> {
  const stream = Readable.from([buf]);
  const withTransforms = Object.assign(stream, {
    transformToByteArray: async (): Promise<Uint8Array> => new Uint8Array(buf),
    transformToString: async (encoding?: BufferEncoding): Promise<string> =>
      buf.toString(encoding ?? 'utf8'),
    transformToWebStream: (): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({
        start(controller): void {
          controller.enqueue(new Uint8Array(buf));
          controller.close();
        },
      }),
  });
  return withTransforms as unknown as NonNullable<GetObjectCommandOutput['Body']>;
}

export interface MockS3Options {
  objects?: Readonly<Record<string, Buffer>>;
  onGet?: (bucket: string, key: string) => Buffer | undefined | Promise<Buffer | undefined>;
  onPut?: (input: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType?: string;
    cacheControl?: string;
  }) => void | Promise<void>;
}

export interface MockS3Controller {
  client: S3LikeClient;
  getCommands: GetObjectCommand[];
  putCommands: PutObjectCommand[];
  storedObjects: Map<string, { body: Buffer; contentType?: string; cacheControl?: string }>;
}

export function createMockS3Client(options: MockS3Options = {}): MockS3Controller {
  const initialObjects = new Map<string, Buffer>(Object.entries(options.objects ?? {}));
  const storedObjects = new Map<
    string,
    { body: Buffer; contentType?: string; cacheControl?: string }
  >();
  const getCommands: GetObjectCommand[] = [];
  const putCommands: PutObjectCommand[] = [];

  const client: S3LikeClient = {
    async send(
      command: GetObjectCommand | PutObjectCommand,
    ): Promise<Partial<GetObjectCommandOutput> | Partial<PutObjectCommandOutput>> {
      if (command instanceof GetObjectCommand) {
        getCommands.push(command);
        const bucket = command.input.Bucket ?? '';
        const key = command.input.Key ?? '';
        const customBuf = options.onGet ? await options.onGet(bucket, key) : undefined;
        const buf = customBuf ?? initialObjects.get(`${bucket}/${key}`) ?? initialObjects.get(key);
        if (!buf) {
          const err = new Error(`NoSuchKey: ${bucket}/${key}`);
          err.name = 'NoSuchKey';
          throw err;
        }
        return { Body: toS3StreamBody(buf) };
      }

      if (command instanceof PutObjectCommand) {
        putCommands.push(command);
        const bucket = command.input.Bucket ?? '';
        const key = command.input.Key ?? '';
        const rawBody = command.input.Body;
        const body = Buffer.isBuffer(rawBody)
          ? rawBody
          : rawBody instanceof Uint8Array
            ? Buffer.from(rawBody)
            : typeof rawBody === 'string'
              ? Buffer.from(rawBody)
              : Buffer.alloc(0);

        if (options.onPut) {
          await options.onPut({
            bucket,
            key,
            body,
            contentType: command.input.ContentType,
            cacheControl: command.input.CacheControl,
          });
        }
        storedObjects.set(`${bucket}/${key}`, {
          body,
          contentType: command.input.ContentType,
          cacheControl: command.input.CacheControl,
        });
        return {};
      }

      throw new Error('Unsupported S3 command in mock');
    },
  };

  return { client, getCommands, putCommands, storedObjects };
}

export type BedrockScriptStep = { type: 'text'; text: string } | { type: 'error'; error: Error };

export interface MockBedrockController {
  client: BedrockLikeClient;
  commands: ConverseCommand[];
}

export function createMockBedrockClient(
  steps: ReadonlyArray<BedrockScriptStep> | ((cmd: ConverseCommand) => string | Promise<string>),
): MockBedrockController {
  const commands: ConverseCommand[] = [];
  let index = 0;

  const client: BedrockLikeClient = {
    async send(command: ConverseCommand): Promise<Partial<ConverseCommandOutput>> {
      commands.push(command);
      if (typeof steps === 'function') {
        const text = await steps(command);
        return {
          output: {
            message: {
              role: 'assistant',
              content: [{ text }],
            },
          },
        };
      }

      const step = steps[Math.min(index, steps.length - 1)];
      index += 1;
      if (!step) {
        throw new Error('No mocked Bedrock response configured');
      }
      if (step.type === 'error') {
        throw step.error;
      }
      return {
        output: {
          message: {
            role: 'assistant',
            content: [{ text: step.text }],
          },
        },
      };
    },
  };

  return { client, commands };
}

export interface MockRekognitionController {
  client: RekognitionLikeClient;
  commands: DetectFacesCommand[];
}

export function createMockRekognitionClient(
  facesOrHandler:
    | ReadonlyArray<FaceDetail>
    | ((
        command: DetectFacesCommand,
      ) => Partial<DetectFacesCommandOutput> | Promise<Partial<DetectFacesCommandOutput>>),
): MockRekognitionController {
  const commands: DetectFacesCommand[] = [];

  const client: RekognitionLikeClient = {
    async send(command: DetectFacesCommand): Promise<Partial<DetectFacesCommandOutput>> {
      commands.push(command);
      if (typeof facesOrHandler === 'function') {
        return facesOrHandler(command);
      }
      return {
        FaceDetails: [...facesOrHandler],
      };
    },
  };

  return { client, commands };
}

export interface MockDynamoOptions {
  ngos?: Readonly<Record<string, NGO>>;
  wishes?: Readonly<Record<string, Record<string, unknown>>>;
  onGet?: (command: GetCommand) => Partial<GetCommandOutput> | Promise<Partial<GetCommandOutput>>;
  onPut?: (command: PutCommand) => void | Promise<void>;
}

export interface MockDynamoController {
  client: DynamoDocLikeClient;
  getCommands: GetCommand[];
  putCommands: PutCommand[];
  wishes: Map<string, Record<string, unknown>>;
}

export function createMockDynamoDocClient(options: MockDynamoOptions = {}): MockDynamoController {
  const ngos = new Map<string, NGO>(Object.entries(options.ngos ?? {}));
  const wishes = new Map<string, Record<string, unknown>>(Object.entries(options.wishes ?? {}));
  const getCommands: GetCommand[] = [];
  const putCommands: PutCommand[] = [];

  const client: DynamoDocLikeClient = {
    async send(
      command: GetCommand | PutCommand,
    ): Promise<Partial<GetCommandOutput> | Partial<PutCommandOutput>> {
      if (command instanceof GetCommand) {
        getCommands.push(command);
        if (options.onGet) {
          return options.onGet(command);
        }
        const ngoId = typeof command.input.Key?.ngoId === 'string' ? command.input.Key.ngoId : '';
        const ngo = ngos.get(ngoId);
        return ngo ? { Item: { ...ngo } } : {};
      }

      if (command instanceof PutCommand) {
        putCommands.push(command);
        if (options.onPut) {
          await options.onPut(command);
        }
        const item = command.input.Item ?? {};
        const wishId = typeof item.wishId === 'string' ? item.wishId : '';
        const hasCondition =
          typeof command.input.ConditionExpression === 'string' &&
          command.input.ConditionExpression.includes('attribute_not_exists(wishId)');

        if (hasCondition && wishId && wishes.has(wishId)) {
          const err = new Error('The conditional request failed');
          err.name = 'ConditionalCheckFailedException';
          throw err;
        }
        if (wishId) {
          wishes.set(wishId, { ...item });
        }
        return {};
      }

      throw new Error('Unsupported DynamoDB command in mock');
    },
  };

  return { client, getCommands, putCommands, wishes };
}

export function makeTestConfig(overrides: Partial<PipelineConfig> = {}): PipelineConfig {
  return {
    wishesTable: 'WishTree-Wishes',
    ngosTable: 'WishTree-NGOs',
    donorsTable: 'WishTree-Donors',
    lettersBucket: 'wish-tree-letters',
    redactedBucket: 'wish-tree-redacted',
    cdnUrl: 'https://cdn.example.net',
    bedrockModelId: 'apac.amazon.nova-pro-v1:0',
    bedrockRegion: 'ap-south-1',
    awsRegion: 'ap-south-1',
    ...overrides,
  };
}

export function makeTestNgo(overrides: Partial<NGO> = {}): NGO {
  return {
    ngoId: 'ngo-hope',
    name: 'Hope Foundation',
    city: '  new   delhi  ',
    contactEmail: 'contact@hopefoundation.example.org',
    address: '12 Seva Marg, New Delhi 110001',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

export function makeS3Event(
  records: ReadonlyArray<{ bucket?: string; key: string; size?: number }>,
): S3Event {
  const mapped: S3EventRecord[] = records.map((rec, idx) => ({
    eventVersion: '2.1',
    eventSource: 'aws:s3',
    awsRegion: 'ap-south-1',
    eventTime: '2026-06-01T10:00:00.000Z',
    eventName: 'ObjectCreated:Put',
    userIdentity: { principalId: 'AWS:test' },
    requestParameters: { sourceIPAddress: '127.0.0.1' },
    responseElements: {
      'x-amz-request-id': `req-${idx}`,
      'x-amz-id-2': `id2-${idx}`,
    },
    s3: {
      s3SchemaVersion: '1.0',
      configurationId: 'wish-tree-pipeline-trigger',
      bucket: {
        name: rec.bucket ?? 'wish-tree-letters',
        ownerIdentity: { principalId: 'test-owner' },
        arn: `arn:aws:s3:::${rec.bucket ?? 'wish-tree-letters'}`,
      },
      object: {
        key: rec.key,
        size: rec.size ?? 1024,
        eTag: `etag-${idx}`,
        sequencer: `seq-${idx}`,
      },
    },
  }));

  return { Records: mapped };
}

export function makeLambdaContext(): Context {
  return {
    callbackWaitsForEmptyEventLoop: false,
    functionName: 'wish-tree-pipeline',
    functionVersion: '$LATEST',
    invokedFunctionArn: 'arn:aws:lambda:ap-south-1:123456789012:function:wish-tree-pipeline',
    memoryLimitInMB: '512',
    awsRequestId: 'req-lambda-001',
    logGroupName: '/aws/lambda/wish-tree-pipeline',
    logStreamName: '2026/06/01/[$LATEST]abc',
    getRemainingTimeInMillis: (): number => 30000,
    done: (): void => {},
    fail: (): void => {},
    succeed: (): void => {},
  };
}
