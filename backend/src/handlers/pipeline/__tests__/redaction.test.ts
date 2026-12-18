import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import jpegJs from 'jpeg-js';
import { PNG } from 'pngjs';
import { createLogger } from '../logger';
import { createImageRedactor } from '../redaction';
import {
  createCaptureSink,
  createMockRekognitionClient,
  createOversizedJpegHeaderBuffer,
  createRgbaBuffer,
  encodeJpeg,
  encodePngWithText,
  encodeUprightAsOrientation6Raw,
  getPixel,
  hasJpegApp1,
  hasPngMetadataChunks,
  injectExifOrientation,
  lumaStdDevInRect,
  paintHighContrastPattern,
  paintRect,
} from './_helpers';

describe('createImageRedactor', () => {
  it('strips EXIF APP1 from JPEG and ancillary tEXt chunks from PNG when 0 faces are detected', async () => {
    const capture = createCaptureSink();
    const rekognition = createMockRekognitionClient([]);
    const redact = createImageRedactor({
      client: rekognition.client,
      logger: createLogger(capture.sink),
    });

    const rgba = createRgbaBuffer(64, 48, [40, 120, 200, 255]);
    const jpegWithExif = injectExifOrientation(encodeJpeg(64, 48, rgba), 1, 'MM');
    assert.equal(hasJpegApp1(jpegWithExif), true);

    const jpegOut = await redact({ imageBytes: jpegWithExif, contentType: 'image/jpeg' });
    assert.equal(jpegOut.facesBlurred, 0);
    assert.equal(jpegOut.contentType, 'image/jpeg');
    assert.equal(hasJpegApp1(jpegOut.buffer), false);
    const decodedJpeg = jpegJs.decode(jpegOut.buffer, { useTArray: true });
    assert.equal(decodedJpeg.width, 64);
    assert.equal(decodedJpeg.height, 48);

    const pngWithText = encodePngWithText(64, 48, rgba, {
      Author: 'Private Child Name',
      School: 'Sunshine School',
    });
    assert.equal(hasPngMetadataChunks(pngWithText), true);

    const pngOut = await redact({ imageBytes: pngWithText, contentType: 'image/png' });
    assert.equal(pngOut.facesBlurred, 0);
    assert.equal(pngOut.contentType, 'image/png');
    assert.equal(hasPngMetadataChunks(pngOut.buffer), false);
    const decodedPng = PNG.sync.read(pngOut.buffer);
    assert.equal(decodedPng.width, 64);
    assert.equal(decodedPng.height, 48);
  });

  it('heavily blurs 1 face inside bounding box while preserving pixels outside margin', async () => {
    const width = 120;
    const height = 120;
    const rgba = createRgbaBuffer(width, height, [20, 180, 60, 255]);
    paintHighContrastPattern(rgba, width, 40, 40, 80, 80);

    const beforeStdDev = lumaStdDevInRect(rgba, width, 44, 44, 76, 76);
    assert.ok(beforeStdDev > 100, `Expected high contrast before blur, got ${beforeStdDev}`);

    const pngBuf = encodePngWithText(width, height, rgba);
    const capture = createCaptureSink();
    const rekognition = createMockRekognitionClient([
      {
        BoundingBox: {
          Left: 40 / width,
          Top: 40 / height,
          Width: 40 / width,
          Height: 40 / height,
        },
      },
    ]);

    const redact = createImageRedactor({
      client: rekognition.client,
      logger: createLogger(capture.sink),
    });

    const result = await redact({ imageBytes: pngBuf, contentType: 'image/png' });
    assert.equal(result.facesBlurred, 1);

    const decoded = PNG.sync.read(result.buffer);
    const afterStdDev = lumaStdDevInRect(decoded.data, width, 44, 44, 76, 76);
    assert.ok(afterStdDev < 25, `Expected heavily blurred face region, got stdDev=${afterStdDev}`);

    assert.deepEqual(getPixel(decoded.data, width, 10, 10), [20, 180, 60, 255]);
    assert.deepEqual(getPixel(decoded.data, width, 110, 110), [20, 180, 60, 255]);
  });

  it('blurs multiple faces in one image while preserving unmasked background', async () => {
    const width = 160;
    const height = 120;
    const rgba = createRgbaBuffer(width, height, [25, 110, 210, 255]);
    paintHighContrastPattern(rgba, width, 16, 20, 48, 52);
    paintHighContrastPattern(rgba, width, 112, 68, 144, 100);

    const pngBuf = encodePngWithText(width, height, rgba);
    const capture = createCaptureSink();
    const rekognition = createMockRekognitionClient([
      {
        BoundingBox: {
          Left: 16 / width,
          Top: 20 / height,
          Width: 32 / width,
          Height: 32 / height,
        },
      },
      {
        BoundingBox: {
          Left: 112 / width,
          Top: 68 / height,
          Width: 32 / width,
          Height: 32 / height,
        },
      },
    ]);

    const redact = createImageRedactor({
      client: rekognition.client,
      logger: createLogger(capture.sink),
    });

    const result = await redact({ imageBytes: pngBuf, contentType: 'image/png' });
    assert.equal(result.facesBlurred, 2);

    const decoded = PNG.sync.read(result.buffer);
    assert.ok(lumaStdDevInRect(decoded.data, width, 20, 24, 44, 48) < 25);
    assert.ok(lumaStdDevInRect(decoded.data, width, 116, 72, 140, 96) < 25);
    assert.deepEqual(getPixel(decoded.data, width, 80, 60), [25, 110, 210, 255]);
  });

  it('clamps out-of-bounds Rekognition bounding boxes and skips degenerate boxes', async () => {
    const width = 100;
    const height = 80;
    const rgba = createRgbaBuffer(width, height, [100, 100, 100, 255]);
    paintHighContrastPattern(rgba, width, 0, 0, 30, 30);

    const pngBuf = encodePngWithText(width, height, rgba);
    const capture = createCaptureSink();
    const rekognition = createMockRekognitionClient([
      { BoundingBox: { Left: -0.05, Top: -0.05, Width: 0.35, Height: 0.35 } },
      { BoundingBox: { Left: 0.8, Top: 0.8, Width: 0.4, Height: 0.4 } },
      { BoundingBox: { Left: 0.5, Top: 0.5, Width: 0, Height: 0.2 } },
    ]);

    const redact = createImageRedactor({
      client: rekognition.client,
      logger: createLogger(capture.sink),
    });

    const result = await redact({ imageBytes: pngBuf, contentType: 'image/png' });
    assert.equal(result.facesBlurred, 2);

    const decoded = PNG.sync.read(result.buffer);
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
  });

  it('normalizes rotated EXIF Orientation 6 (90 deg CW) JPEGs before blurring and strips EXIF', async () => {
    const uprightW = 120;
    const uprightH = 80;
    const upright = createRgbaBuffer(uprightW, uprightH, [30, 140, 220, 255]);
    // Upright face on the right half
    paintHighContrastPattern(upright, uprightW, 76, 16, 108, 48);
    // Bright red marker on the top-left outside face margin
    paintRect(upright, uprightW, 8, 8, 24, 24, [220, 30, 30, 255]);

    const coded = encodeUprightAsOrientation6Raw(upright, uprightW, uprightH);
    assert.equal(coded.width, 80);
    assert.equal(coded.height, 120);

    for (const byteOrder of ['MM', 'II'] as const) {
      const rotatedJpeg = injectExifOrientation(
        encodeJpeg(coded.width, coded.height, coded.data, 95),
        6,
        byteOrder,
      );
      assert.equal(hasJpegApp1(rotatedJpeg), true);

      const capture = createCaptureSink();
      const rekognition = createMockRekognitionClient([
        {
          // Rekognition reports coordinates in upright 120x80 space
          BoundingBox: {
            Left: 76 / uprightW,
            Top: 16 / uprightH,
            Width: 32 / uprightW,
            Height: 32 / uprightH,
          },
        },
      ]);

      const redact = createImageRedactor({
        client: rekognition.client,
        logger: createLogger(capture.sink),
      });

      const result = await redact({ imageBytes: rotatedJpeg, contentType: 'image/jpeg' });
      assert.equal(result.facesBlurred, 1);
      assert.equal(hasJpegApp1(result.buffer), false);

      const decoded = jpegJs.decode(result.buffer, { useTArray: true });
      assert.equal(decoded.width, uprightW, `Expected upright width for ${byteOrder}`);
      assert.equal(decoded.height, uprightH, `Expected upright height for ${byteOrder}`);

      const blurredFaceStdDev = lumaStdDevInRect(decoded.data, uprightW, 80, 20, 104, 44);
      assert.ok(
        blurredFaceStdDev < 30,
        `Expected upright face blurred (${byteOrder}), got stdDev=${blurredFaceStdDev}`,
      );

      const [r, g, b] = getPixel(decoded.data, uprightW, 16, 16);
      assert.ok(
        r > 170 && g < 80 && b < 80,
        `Expected preserved red marker at (16,16), got ${r},${g},${b}`,
      );
    }
  });

  it('rejects corrupt, empty, unsupported, and oversized >25MP buffers cleanly', async () => {
    const capture = createCaptureSink();
    const rekognition = createMockRekognitionClient([]);
    const redact = createImageRedactor({
      client: rekognition.client,
      logger: createLogger(capture.sink),
    });

    await assert.rejects(
      () => redact({ imageBytes: Buffer.alloc(0), contentType: 'image/jpeg' }),
      /empty|invalid|corrupt/i,
    );

    await assert.rejects(
      () => redact({ imageBytes: Buffer.from('not an image at all'), contentType: 'image/jpeg' }),
      /invalid|unsupported|jpeg|magic/i,
    );

    await assert.rejects(
      () =>
        redact({ imageBytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), contentType: 'image/jpeg' }),
      /.+/,
    );

    const oversizedJpeg = createOversizedJpegHeaderBuffer(6000, 5000);
    await assert.rejects(
      () => redact({ imageBytes: oversizedJpeg, contentType: 'image/jpeg' }),
      /resolution|mp|exceed|size|pixel/i,
    );

    assert.equal(rekognition.commands.length, 0);
  });
});
