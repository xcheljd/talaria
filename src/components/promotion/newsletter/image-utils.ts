/**
 * Image helpers for the Newsletter editor: client-side compression of pasted
 * or dropped images so the resulting email HTML stays small.
 */

const MAX_IMAGE_WIDTH = 600;
const MAX_IMAGE_SIZE_KB = 200;
/** Formats mail apps show. Anything else (WebP, AVIF, SVG) is converted. */
const EMAIL_FORMAT = /^data:image\/(png|jpe?g|gif);/i;

/**
 * JPEG, unless the image has transparent areas: JPEG has no transparency and
 * would turn them black, so those stay PNG. If that PNG is too heavy for an
 * email, fall back to JPEG on white.
 */
function encodeCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D
): string {
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let transparent = false;
  for (let i = 3; i < data.length && !transparent; i += 4) {
    transparent = data[i] < 250;
  }
  if (transparent) {
    const png = canvas.toDataURL('image/png');
    if (png.length <= MAX_IMAGE_SIZE_KB * 1024) return png;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas.toDataURL('image/jpeg', 0.8);
}

/**
 * Compress an image data URL using canvas resize.
 * Returns the compressed data URL and a warning if the image is still large.
 */
export function compressImage(
  dataUrl: string
): Promise<{ src: string; warning?: string }> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => {
      const { width, height } = img;
      // Keep it as is when it already fits the email (or has no usable size)
      if (
        !width ||
        !height ||
        (EMAIL_FORMAT.test(dataUrl) &&
          width <= MAX_IMAGE_WIDTH &&
          dataUrl.length < MAX_IMAGE_SIZE_KB * 1024)
      ) {
        resolve({ src: dataUrl });
        return;
      }

      const scale = Math.min(1, MAX_IMAGE_WIDTH / width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ src: dataUrl });
        return;
      }

      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressed = encodeCanvas(canvas, ctx);

      const sizeKB = Math.round(compressed.length / 1024);
      const warning =
        sizeKB > MAX_IMAGE_SIZE_KB
          ? `Image is ${sizeKB}KB (base64). Large images may not display in some email clients.`
          : undefined;

      resolve({ src: compressed, warning });
    };
    img.onerror = () => resolve({ src: dataUrl });
    img.src = dataUrl;
  });
}
