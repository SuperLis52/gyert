// Canvas JPEG encoders differ in application markers. Discard EXIF, XMP,
// comments and other ancillary metadata without recompressing the crop.
// Check every scan, including markers after progressive entropy data.
const prefix = "data:image/jpeg;base64,";
function requireValid(value) {
  if (!value)
    throw Object.assign(Error("Invalid portrait"), { statusCode: 400 });
}
export function normalizePortrait(value) {
  requireValid(typeof value === "string" && value.startsWith(prefix));
  const encoded = value.slice(prefix.length);
  requireValid(
    /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) && encoded.length % 4 === 0,
  );
  const bytes = atob(encoded);
  if (bytes.length > 65536)
    throw Object.assign(Error("Portrait too large"), { statusCode: 413 });
  const byte = (i) => bytes.charCodeAt(i);
  const word = (i) => byte(i) * 256 + byte(i + 1);
  requireValid(
    bytes.length >= 16 && btoa(bytes) === encoded && word(0) === 0xffd8,
  );
  let frame = false,
    scan = false,
    i = 2;
  const parts = [bytes.slice(0, 2)];
  while (i < bytes.length) {
    requireValid(byte(i) === 255);
    while (byte(i) === 255) i++;
    const start = i - 1,
      marker = byte(i++);
    if (marker === 0xd9) {
      requireValid(scan && i === bytes.length);
      parts.push(bytes.slice(start));
      return prefix + btoa(parts.join(""));
    }
    const length = word(i),
      end = i + length;
    requireValid(length >= 2 && end <= bytes.length - 2);
    if (marker === 0xc0 || marker === 0xc2) {
      requireValid(!frame && length >= 11 && byte(i + 2) === 8);
      const h = word(i + 3),
        w = word(i + 5);
      requireValid(w > 0 && w <= 1024 && h > 0 && h <= 1024);
      frame = true;
    } else if (marker === 0xda) {
      requireValid(frame && length >= 8);
      scan = true;
    } else if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) {
      const jfif = marker === 0xe0 && bytes.startsWith("JFIF\0", i + 2);
      const icc = marker === 0xe2 && bytes.startsWith("ICC_PROFILE\0", i + 2);
      const adobe = marker === 0xee && bytes.startsWith("Adobe", i + 2);
      if (!jfif && !icc && !adobe) {
        i = end;
        continue;
      }
    } else requireValid([0xdb, 0xc4, 0xdd].includes(marker));
    i = end;
    if (marker === 0xda) {
      while (i < bytes.length) {
        if (byte(i) !== 255) {
          i++;
          continue;
        }
        const next = byte(i + 1);
        if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
        i += 2;
      }
      requireValid(i > end);
    }
    parts.push(bytes.slice(start, i));
  }
  requireValid(false);
}
