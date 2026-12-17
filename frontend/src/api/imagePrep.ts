/**
 * Prepares a photo in the browser before it is uploaded (issue #21):
 * - the browser applies the EXIF orientation to the pixels (all 8 values),
 * - the longest side is capped at MAX_EDGE, and a smaller photo is never upscaled,
 * - the photo is re-encoded as a JPEG by the browser's own encoder, which writes no EXIF,
 *   so location, device and time are dropped.
 *
 * Platform only, no dependency: createImageBitmap with imageOrientation 'from-image'
 * (Chrome 112, Firefox 111, Safari 16) and canvas.toBlob. An older browser rejects
 * 'from-image', so the photo fails with ImagePrepError instead of going up sideways.
 */

/** Longest side in pixels. A 4:3 photo at 2048 x 1536 stays under Claude's 4784-token limit. */
export const MAX_EDGE = 2048;
/** JPEG quality for the re-encode, where the file size curve flattens. */
export const JPEG_QUALITY = 0.85;
/** Every prepared photo is a JPEG, whatever was picked. */
export const PREPARED_TYPE = 'image/jpeg';

/** A photo the browser could not decode or re-encode, for example a damaged file. */
export class ImagePrepError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ImagePrepError';
  }
}

export type PreparePhoto = (photo: Blob) => Promise<Blob>;

/** The size that fits within maxEdge on the longest side, keeping the aspect ratio. */
export function fitWithin(width: number, height: number, maxEdge = MAX_EDGE) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

const toBlob = (canvas: HTMLCanvasElement) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, PREPARED_TYPE, JPEG_QUALITY));

/** Returns an upright JPEG with no EXIF, at most MAX_EDGE on its longest side. */
export const prepareImage: PreparePhoto = async (photo) => {
  let bitmap: ImageBitmap;
  try {
    // The bitmap comes out upright, with width and height after the orientation.
    bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' });
  } catch (e) {
    throw new ImagePrepError('The photo could not be decoded', { cause: e });
  }
  const canvas = document.createElement('canvas');
  try {
    if (bitmap.width === 0 || bitmap.height === 0)
      throw new ImagePrepError('The photo has no pixels');
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ImagePrepError('No canvas to draw the photo on');
    // JPEG has no transparency: without a background, a transparent PNG turns black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const out = await toBlob(canvas);
    // A browser that cannot write JPEG falls back to PNG, which the upload policy would refuse.
    if (!out || out.type !== PREPARED_TYPE || out.size === 0)
      throw new ImagePrepError('The photo could not be re-encoded');
    return out;
  } finally {
    bitmap.close();
    // Free the canvas memory now: phones hold little of it.
    canvas.width = 0;
    canvas.height = 0;
  }
};
