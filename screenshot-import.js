import { native, request } from './platform.js';

export async function recognizeScreenshot(file, source, exam) {
  if (!native) throw Error('Per importare uno screenshot con Luna, apri Quaderno Matematico per Windows.');

  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw Error('Lo screenshot non è leggibile.'); }

  let image;
  try {
    const scale = Math.min(1, 3200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    image = canvas.toDataURL('image/png');
    if (image.length > 10 * 1024 * 1024) image = canvas.toDataURL('image/jpeg', 0.94);
  } finally {
    bitmap.close();
  }
  return request('importScreenshot', { image, source, exam });
}
