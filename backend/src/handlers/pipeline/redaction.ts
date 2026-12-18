import { DetectFacesCommand } from '@aws-sdk/client-rekognition';
import jpegJs from 'jpeg-js';
import { PNG } from 'pngjs';
import type {
  ImageContentType,
  Logger,
  RedactImageInput,
  RedactionResult,
  RekognitionLikeClient,
} from './types.js';

const MAX_PIXELS = 25_000_000;
const MAX_JPEG_MEMORY_MB = 128;
const JPEG_ENCODE_QUALITY = 85;
const FACE_BOX_MARGIN = 0.12;
const BLUR_PASSES = 3;
const MIN_BLUR_RADIUS = 12;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export interface CreateImageRedactorOptions {
  client: RekognitionLikeClient;
  logger: Logger;
}

interface DecodedImage {
  data: Uint8Array;
  width: number;
  height: number;
  exifOrientation: number;
}

function assertValidImageBuffer(imageBytes: Buffer, contentType: ImageContentType): void {
  if (!Buffer.isBuffer(imageBytes) || imageBytes.length === 0) {
    throw new Error('Image buffer is empty or invalid');
  }

  if (contentType === 'image/jpeg') {
    if (
      imageBytes.length < 4 ||
      imageBytes[0] !== 0xff ||
      imageBytes[1] !== 0xd8 ||
      imageBytes[2] !== 0xff
    ) {
      throw new Error('Invalid JPEG image: missing JPEG magic bytes');
    }
    return;
  }

  if (contentType === 'image/png') {
    if (imageBytes.length < 24) {
      throw new Error('Invalid PNG image: buffer too small');
    }
    for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
      if (imageBytes[i] !== PNG_SIGNATURE[i]) {
        throw new Error('Invalid PNG image: missing PNG magic bytes');
      }
    }
    // Check IHDR dimensions before PNG.sync.read allocates pixel memory.
    const ihdrType = imageBytes.subarray(12, 16).toString('ascii');
    if (ihdrType !== 'IHDR') {
      throw new Error('Invalid PNG image: missing IHDR header');
    }
    const width = imageBytes.readUInt32BE(16);
    const height = imageBytes.readUInt32BE(20);
    assertDimensionsWithinCap(width, height);
    return;
  }

  throw new Error(`Unsupported image content type: ${String(contentType)}`);
}

function assertDimensionsWithinCap(width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}x${height}`);
  }
  if (width * height > MAX_PIXELS) {
    throw new Error(
      `Image resolution ${width}x${height} (${width * height} pixels) exceeds ${MAX_PIXELS} pixel limit`,
    );
  }
}

function readUInt16(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readUInt32(buf: Buffer, offset: number, littleEndian: boolean): number {
  return littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function parseExifOrientationFromTiff(buf: Buffer, tiffStart: number, segmentEnd: number): number {
  if (tiffStart + 8 > segmentEnd) {
    return 1;
  }

  const byteOrder = buf.subarray(tiffStart, tiffStart + 2).toString('ascii');
  let littleEndian: boolean;
  if (byteOrder === 'II') {
    littleEndian = true;
  } else if (byteOrder === 'MM') {
    littleEndian = false;
  } else {
    return 1;
  }

  if (readUInt16(buf, tiffStart + 2, littleEndian) !== 0x002a) {
    return 1;
  }

  const ifd0Offset = readUInt32(buf, tiffStart + 4, littleEndian);
  const ifdStart = tiffStart + ifd0Offset;
  if (ifdStart < tiffStart || ifdStart + 2 > segmentEnd) {
    return 1;
  }

  const entryCount = readUInt16(buf, ifdStart, littleEndian);
  const entriesStart = ifdStart + 2;
  for (let i = 0; i < entryCount; i += 1) {
    const entryOffset = entriesStart + i * 12;
    if (entryOffset + 12 > segmentEnd) {
      break;
    }

    const tag = readUInt16(buf, entryOffset, littleEndian);
    if (tag !== 0x0112) {
      continue;
    }

    const type = readUInt16(buf, entryOffset + 2, littleEndian);
    const count = readUInt32(buf, entryOffset + 4, littleEndian);
    if (type !== 3 || count < 1) {
      return 1;
    }

    const orientation = readUInt16(buf, entryOffset + 8, littleEndian);
    return orientation >= 1 && orientation <= 8 ? orientation : 1;
  }

  return 1;
}

function parseJpegExifOrientation(buf: Buffer): number {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    return 1;
  }

  let offset = 2;
  while (offset + 1 < buf.length) {
    while (offset < buf.length && buf[offset] !== 0xff) {
      offset += 1;
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) {
      break;
    }

    const marker = buf[offset]!;
    offset += 1;

    // Start of Scan or End of Image: no more APP segments follow.
    if (marker === 0xda || marker === 0xd9) {
      break;
    }

    // Standalone markers without length payload (RST0..RST7, TEM, SOI).
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }

    if (offset + 2 > buf.length) {
      break;
    }

    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) {
      break;
    }

    const payloadStart = offset + 2;
    const segmentEnd = offset + segmentLength;

    if (
      marker === 0xe1 &&
      payloadStart + 6 <= segmentEnd &&
      buf[payloadStart] === 0x45 && // E
      buf[payloadStart + 1] === 0x78 && // x
      buf[payloadStart + 2] === 0x69 && // i
      buf[payloadStart + 3] === 0x66 && // f
      buf[payloadStart + 4] === 0x00 &&
      buf[payloadStart + 5] === 0x00
    ) {
      return parseExifOrientationFromTiff(buf, payloadStart + 6, segmentEnd);
    }

    offset = segmentEnd;
  }

  return 1;
}

function normalizeExifOrientation(
  src: Uint8Array,
  width: number,
  height: number,
  orientation: number,
): { data: Uint8Array; width: number; height: number } {
  if (orientation <= 1 || orientation > 8) {
    return { data: src, width, height };
  }

  const swapDimensions = orientation >= 5;
  const outWidth = swapDimensions ? height : width;
  const outHeight = swapDimensions ? width : height;
  const dst = new Uint8Array(outWidth * outHeight * 4);

  for (let sy = 0; sy < height; sy += 1) {
    for (let sx = 0; sx < width; sx += 1) {
      let dx: number;
      let dy: number;

      switch (orientation) {
        case 2:
          dx = width - 1 - sx;
          dy = sy;
          break;
        case 3:
          dx = width - 1 - sx;
          dy = height - 1 - sy;
          break;
        case 4:
          dx = sx;
          dy = height - 1 - sy;
          break;
        case 5:
          dx = sy;
          dy = sx;
          break;
        case 6:
          dx = height - 1 - sy;
          dy = sx;
          break;
        case 7:
          dx = height - 1 - sy;
          dy = width - 1 - sx;
          break;
        case 8:
          dx = sy;
          dy = width - 1 - sx;
          break;
        default:
          dx = sx;
          dy = sy;
          break;
      }

      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (dy * outWidth + dx) * 4;
      dst[dstIdx] = src[srcIdx]!;
      dst[dstIdx + 1] = src[srcIdx + 1]!;
      dst[dstIdx + 2] = src[srcIdx + 2]!;
      dst[dstIdx + 3] = src[srcIdx + 3]!;
    }
  }

  return { data: dst, width: outWidth, height: outHeight };
}

function decodeImage(imageBytes: Buffer, contentType: ImageContentType): DecodedImage {
  if (contentType === 'image/jpeg') {
    const exifOrientation = parseJpegExifOrientation(imageBytes);
    const decoded = jpegJs.decode(imageBytes, {
      useTArray: true,
      maxResolutionInMP: 25,
      maxMemoryUsageInMB: MAX_JPEG_MEMORY_MB,
    });
    assertDimensionsWithinCap(decoded.width, decoded.height);
    if (decoded.data.length !== decoded.width * decoded.height * 4) {
      throw new Error('Decoded JPEG pixel buffer has unexpected length');
    }
    const normalized = normalizeExifOrientation(
      decoded.data,
      decoded.width,
      decoded.height,
      exifOrientation,
    );
    return {
      data: normalized.data,
      width: normalized.width,
      height: normalized.height,
      exifOrientation,
    };
  }

  const parsed = PNG.sync.read(imageBytes);
  assertDimensionsWithinCap(parsed.width, parsed.height);
  if (parsed.data.length !== parsed.width * parsed.height * 4) {
    throw new Error('Decoded PNG pixel buffer has unexpected length');
  }

  return {
    data: new Uint8Array(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength),
    width: parsed.width,
    height: parsed.height,
    exifOrientation: 1,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function boxBlurHorizontal(
  src: Uint8Array,
  dst: Uint8Array,
  boxW: number,
  boxH: number,
  radius: number,
  prefixR: Int32Array,
  prefixG: Int32Array,
  prefixB: Int32Array,
  prefixA: Int32Array,
): void {
  for (let y = 0; y < boxH; y += 1) {
    const rowOffset = y * boxW * 4;
    prefixR[0] = 0;
    prefixG[0] = 0;
    prefixB[0] = 0;
    prefixA[0] = 0;

    for (let x = 0; x < boxW; x += 1) {
      const idx = rowOffset + x * 4;
      prefixR[x + 1] = prefixR[x]! + src[idx]!;
      prefixG[x + 1] = prefixG[x]! + src[idx + 1]!;
      prefixB[x + 1] = prefixB[x]! + src[idx + 2]!;
      prefixA[x + 1] = prefixA[x]! + src[idx + 3]!;
    }

    for (let x = 0; x < boxW; x += 1) {
      const lo = Math.max(0, x - radius);
      const hi = Math.min(boxW - 1, x + radius);
      const count = hi - lo + 1;
      const idx = rowOffset + x * 4;

      dst[idx] = Math.round((prefixR[hi + 1]! - prefixR[lo]!) / count);
      dst[idx + 1] = Math.round((prefixG[hi + 1]! - prefixG[lo]!) / count);
      dst[idx + 2] = Math.round((prefixB[hi + 1]! - prefixB[lo]!) / count);
      dst[idx + 3] = Math.round((prefixA[hi + 1]! - prefixA[lo]!) / count);
    }
  }
}

function boxBlurVertical(
  src: Uint8Array,
  dst: Uint8Array,
  boxW: number,
  boxH: number,
  radius: number,
  prefixR: Int32Array,
  prefixG: Int32Array,
  prefixB: Int32Array,
  prefixA: Int32Array,
): void {
  const rowStride = boxW * 4;
  for (let x = 0; x < boxW; x += 1) {
    const colOffset = x * 4;
    prefixR[0] = 0;
    prefixG[0] = 0;
    prefixB[0] = 0;
    prefixA[0] = 0;

    for (let y = 0; y < boxH; y += 1) {
      const idx = y * rowStride + colOffset;
      prefixR[y + 1] = prefixR[y]! + src[idx]!;
      prefixG[y + 1] = prefixG[y]! + src[idx + 1]!;
      prefixB[y + 1] = prefixB[y]! + src[idx + 2]!;
      prefixA[y + 1] = prefixA[y]! + src[idx + 3]!;
    }

    for (let y = 0; y < boxH; y += 1) {
      const lo = Math.max(0, y - radius);
      const hi = Math.min(boxH - 1, y + radius);
      const count = hi - lo + 1;
      const idx = y * rowStride + colOffset;

      dst[idx] = Math.round((prefixR[hi + 1]! - prefixR[lo]!) / count);
      dst[idx + 1] = Math.round((prefixG[hi + 1]! - prefixG[lo]!) / count);
      dst[idx + 2] = Math.round((prefixB[hi + 1]! - prefixB[lo]!) / count);
      dst[idx + 3] = Math.round((prefixA[hi + 1]! - prefixA[lo]!) / count);
    }
  }
}

function blurRegion(
  data: Uint8Array,
  imageWidth: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  const boxW = x1 - x0;
  const boxH = y1 - y0;
  if (boxW <= 0 || boxH <= 0) {
    return;
  }

  const radius = Math.max(MIN_BLUR_RADIUS, Math.round(Math.min(boxW, boxH) / 4));
  const regionSize = boxW * boxH * 4;
  const region = new Uint8Array(regionSize);
  const scratch = new Uint8Array(regionSize);

  for (let y = 0; y < boxH; y += 1) {
    const srcStart = ((y0 + y) * imageWidth + x0) * 4;
    const srcEnd = srcStart + boxW * 4;
    region.set(data.subarray(srcStart, srcEnd), y * boxW * 4);
  }

  const maxDim = Math.max(boxW, boxH) + 1;
  const prefixR = new Int32Array(maxDim);
  const prefixG = new Int32Array(maxDim);
  const prefixB = new Int32Array(maxDim);
  const prefixA = new Int32Array(maxDim);

  for (let pass = 0; pass < BLUR_PASSES; pass += 1) {
    boxBlurHorizontal(region, scratch, boxW, boxH, radius, prefixR, prefixG, prefixB, prefixA);
    boxBlurVertical(scratch, region, boxW, boxH, radius, prefixR, prefixG, prefixB, prefixA);
  }

  for (let y = 0; y < boxH; y += 1) {
    const dstStart = ((y0 + y) * imageWidth + x0) * 4;
    const rowStart = y * boxW * 4;
    data.set(region.subarray(rowStart, rowStart + boxW * 4), dstStart);
  }
}

function encodeImage(
  data: Uint8Array,
  width: number,
  height: number,
  contentType: ImageContentType,
): Buffer {
  if (contentType === 'image/jpeg') {
    const encoded = jpegJs.encode({ data, width, height }, JPEG_ENCODE_QUALITY);
    return Buffer.from(encoded.data.buffer, encoded.data.byteOffset, encoded.data.byteLength);
  }

  const outPng = new PNG({ width, height });
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(outPng.data);
  return PNG.sync.write(outPng);
}

export function createImageRedactor(
  options: CreateImageRedactorOptions,
): (input: RedactImageInput) => Promise<RedactionResult> {
  const { client, logger } = options;

  return async (input: RedactImageInput): Promise<RedactionResult> => {
    const { imageBytes, contentType } = input;
    assertValidImageBuffer(imageBytes, contentType);

    const decoded = decodeImage(imageBytes, contentType);
    const detection = await client.send(
      new DetectFacesCommand({
        Image: { Bytes: imageBytes },
        Attributes: ['DEFAULT'],
      }),
    );

    let facesBlurred = 0;
    const faces = detection.FaceDetails ?? [];
    for (const face of faces) {
      const box = face.BoundingBox;
      if (
        !box ||
        typeof box.Left !== 'number' ||
        typeof box.Top !== 'number' ||
        typeof box.Width !== 'number' ||
        typeof box.Height !== 'number' ||
        !Number.isFinite(box.Left) ||
        !Number.isFinite(box.Top) ||
        !Number.isFinite(box.Width) ||
        !Number.isFinite(box.Height) ||
        box.Width <= 0 ||
        box.Height <= 0
      ) {
        continue;
      }

      const left = clamp(box.Left - box.Width * FACE_BOX_MARGIN, 0, 1);
      const top = clamp(box.Top - box.Height * FACE_BOX_MARGIN, 0, 1);
      const right = clamp(box.Left + box.Width * (1 + FACE_BOX_MARGIN), 0, 1);
      const bottom = clamp(box.Top + box.Height * (1 + FACE_BOX_MARGIN), 0, 1);

      const x0 = Math.round(clamp(Math.floor(left * decoded.width), 0, decoded.width));
      const y0 = Math.round(clamp(Math.floor(top * decoded.height), 0, decoded.height));
      const x1 = Math.round(clamp(Math.ceil(right * decoded.width), 0, decoded.width));
      const y1 = Math.round(clamp(Math.ceil(bottom * decoded.height), 0, decoded.height));

      if (x1 <= x0 || y1 <= y0) {
        continue;
      }

      blurRegion(decoded.data, decoded.width, x0, y0, x1, y1);
      facesBlurred += 1;
    }

    const buffer = encodeImage(decoded.data, decoded.width, decoded.height, contentType);
    logger.info('Image redaction complete', {
      contentType,
      facesBlurred,
      width: decoded.width,
      height: decoded.height,
      exifOrientation: decoded.exifOrientation,
    });

    return {
      buffer,
      contentType,
      facesBlurred,
    };
  };
}
