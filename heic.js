'use strict';

// Decodes HEIC photos for browsers that can't open them. Runs as a background
// worker on a website, or inside the page when index.html is opened from disk
// (browsers don't allow workers there).

const IN_WORKER = typeof document === 'undefined';

async function decodeHeic(buffer) {
  const bytes = new Uint8Array(buffer);
  const heif = await libheif();
  const images = new heif.HeifDecoder().decode(bytes);
  if (!images.length) throw new Error('Not a readable HEIC photo');
  try {
    const image = images.find((i) => i.is_primary && i.is_primary()) || images[0];
    const width = image.get_width();
    const height = image.get_height();
    const pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
    await new Promise((resolve, reject) => {
      image.display(pixels, (done) => (done ? resolve() : reject(new Error('Could not decode HEIC photo'))));
    });
    const colorSpace = isDisplayP3(bytes) ? 'display-p3' : 'srgb';
    return await createImageBitmap(new ImageData(pixels.data, width, height, { colorSpace }));
  } finally {
    for (const image of images) image.free();
  }
}

// iPhones save wide-gamut colour. Looks for the profile's name, "Display P3"
// (stored as UTF-16), near the start of the file.
function isDisplayP3(bytes) {
  const header = String.fromCharCode(...bytes.subarray(0, 32768));
  return header.includes([...'Display P3'].join('\0'));
}

if (IN_WORKER) {
  importScripts('vendor/libheif/libheif-bundle.js');
  onmessage = async (event) => {
    try {
      const bitmap = await decodeHeic(event.data);
      postMessage({ bitmap }, [bitmap]);
    } catch (error) {
      postMessage({ error: String(error) });
    }
  };
}
