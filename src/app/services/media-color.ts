/**
 * Colore dominante della copertina, come fa la Dynamic Island per l'onda
 * sonora: privilegia i pixel più vivaci e lo rende abbastanza luminoso da
 * leggersi sul nero.
 */
export async function dominantColor(source: string): Promise<string | null> {
  const image = new Image();
  image.decoding = 'async';
  image.src = source;
  try {
    await image.decode();
  } catch {
    return null;
  }

  const size = 24;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    return null;
  }
  context.drawImage(image, 0, 0, size, size);

  let pixels: Uint8ClampedArray;
  try {
    pixels = context.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }

  let red = 0;
  let green = 0;
  let blue = 0;
  let total = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const r = pixels[index];
    const g = pixels[index + 1];
    const b = pixels[index + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    // I pixel saturati e non troppo scuri contano di più.
    const weight = 0.05 + ((max - min) / 255) ** 2 * (max / 255);
    red += r * weight;
    green += g * weight;
    blue += b * weight;
    total += weight;
  }
  if (total === 0) {
    return null;
  }

  const [hue, saturation, lightness] = rgbToHsl(red / total, green / total, blue / total);
  if (saturation < 0.12) {
    // Copertina in bianco e nero: niente colore inventato.
    return '235 235 240';
  }
  const [r, g, b] = hslToRgb(
    hue,
    Math.max(saturation, 0.55),
    Math.min(Math.max(lightness, 0.6), 0.78),
  );
  return `${r} ${g} ${b}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  if (max === min) {
    return [0, 0, lightness];
  }
  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue: number;
  if (max === red) {
    hue = (green - blue) / delta + (green < blue ? 6 : 0);
  } else if (max === green) {
    hue = (blue - red) / delta + 2;
  } else {
    hue = (red - green) / delta + 4;
  }
  return [hue / 6, saturation, lightness];
}

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const channel = (offset: number) => {
    const k = (offset + hue * 12) % 12;
    const a = saturation * Math.min(lightness, 1 - lightness);
    return Math.round(255 * (lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [channel(0), channel(8), channel(4)];
}
