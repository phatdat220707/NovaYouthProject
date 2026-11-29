import { z } from "zod";

export const coordinates = z.object({
  lat: z.number().finite().min(22.14).max(22.58),
  lng: z.number().finite().min(113.82).max(114.45),
});
export const observationInput = coordinates.extend({
  title: z.string().trim().min(3).max(100),
  kind: z.enum([
    "bin_with_cigarette_tray",
    "dedicated_cigarette_receptacle",
    "needs_identification",
  ]),
  facilityId: z.string().uuid().optional(),
  reportType: z.enum(["new", "present", "missing", "moved", "covered"]),
  note: z.string().trim().min(10).max(1000),
  observedAt: z.string().datetime(),
  photoId: z.string().uuid(),
});
export const reviewInput = z.object({
  id: z.string().uuid(),
  decision: z.enum(["approved", "rejected"]),
  note: z.string().trim().min(10).max(1000),
  fieldChecked: z.boolean(),
});
export function canReview(
  email: string | undefined,
  confirmed: boolean,
  allowed: string[],
) {
  return confirmed && !!email && allowed.includes(email.trim().toLowerCase());
}
export function validObservationDate(value: string, now = Date.now()) {
  const date = Date.parse(value);
  return (
    Number.isFinite(date) &&
    date <= now + 5 * 60_000 &&
    date >= now - 90 * 86400_000
  );
}
export function normalizeSupabaseUrl(raw: string): string {
  const value = raw.trim().replace(/\/+$/, "");
  if (
    !/^https:\/\/[^/\\\s]/i.test(value) &&
    !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(value)
  )
    return "";
  try {
    const url = new URL(value);
    return url.hostname && !/[@?#\\\s]/.test(value) ? value : "";
  } catch {
    return "";
  }
}

export function isSafePublishableKey(key: string, secretKey?: string): boolean {
  key = key.trim();
  if (!key || key === secretKey?.trim()) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
  if (!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key))
    return false;
  try {
    const b64 = key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from(payload, (c) => c.charCodeAt(0)),
      ),
    );
    return (
      !!data &&
      typeof data === "object" &&
      !Array.isArray(data) &&
      data.role === "anon"
    );
  } catch {
    return false;
  }
}

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function fourCC(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

export function photoMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (pngSignature.every((byte, i) => bytes[i] === byte)) return "image/png";
  if (
    bytes.length >= 12 &&
    fourCC(bytes, 0) === "RIFF" &&
    fourCC(bytes, 8) === "WEBP"
  )
    return "image/webp";
  return null;
}

function validDimensions(width: number, height: number) {
  return (
    width > 0 &&
    height > 0 &&
    width <= 10000 &&
    height <= 10000 &&
    width * height <= 40_000_000
  );
}

function sanitizeJpeg(bytes: Uint8Array, view: DataView) {
  const output = new Uint8Array(bytes.length);
  output.set(bytes.subarray(0, 2));
  let offset = 2,
    written = 2,
    hasFrame = false,
    hasScan = false;
  while (offset < bytes.length) {
    const start = offset;
    if (bytes[offset++] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (!hasScan || offset !== bytes.length) return null;
      output.set(bytes.subarray(start, offset), written);
      return output.subarray(0, written + offset - start);
    }
    if (
      marker < 0xc0 ||
      (marker >= 0xd0 && marker <= 0xd8) ||
      offset + 2 > bytes.length
    )
      return null;
    const size = view.getUint16(offset);
    const end = offset + size;
    if (size < 2 || end > bytes.length) return null;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      if (
        size < 11 ||
        size !== 8 + 3 * bytes[offset + 7] ||
        !validDimensions(view.getUint16(offset + 5), view.getUint16(offset + 3))
      )
        return null;
      hasFrame = true;
    }
    const segmentData = offset + 2;
    offset = end;
    if (marker === 0xda) {
      const components = bytes[segmentData];
      if (!hasFrame || size < 8 || size !== 6 + 2 * components) return null;
      hasScan = true;
      // Stuffed bytes and restart markers belong to the scan's entropy data.
      for (;;) {
        offset = bytes.indexOf(0xff, offset);
        if (offset < 0) return null;
        let next = offset + 1;
        while (bytes[next] === 0xff) next++;
        if (bytes[next] !== 0 && !(bytes[next] >= 0xd0 && bytes[next] <= 0xd7))
          break;
        offset = next + 1;
      }
      if (offset === end) return null;
    }
    if ((marker < 0xe1 || marker > 0xef) && marker !== 0xfe) {
      output.set(bytes.subarray(start, offset), written);
      written += offset - start;
    }
  }
  return null;
}

function sanitizePng(bytes: Uint8Array, view: DataView) {
  const output = new Uint8Array(bytes.length);
  output.set(pngSignature);
  let offset = 8,
    written = 8,
    hasImage = false;
  while (offset + 12 <= bytes.length) {
    const size = view.getUint32(offset);
    const type = fourCC(bytes, offset + 4);
    const end = offset + 12 + size;
    if (end > bytes.length || (offset === 8) !== (type === "IHDR")) return null;
    if (
      type === "IHDR" &&
      (size !== 13 ||
        !validDimensions(
          view.getUint32(offset + 8),
          view.getUint32(offset + 12),
        ))
    )
      return null;
    if (type === "IDAT" && size > 0) hasImage = true;
    if (!["eXIf", "tEXt", "iTXt", "zTXt"].includes(type)) {
      output.set(bytes.subarray(offset, end), written);
      written += end - offset;
    }
    if (type === "IEND")
      return size === 0 && hasImage && end === bytes.length
        ? output.subarray(0, written)
        : null;
    offset = end;
  }
  return null;
}

function uint24(bytes: Uint8Array, offset: number) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function webpDimensions(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  size: number,
  type: string,
) {
  if (
    type === "VP8 " &&
    size >= 10 &&
    (bytes[offset] & 1) === 0 &&
    uint24(bytes, offset + 3) === 0x2a019d
  ) {
    return [
      view.getUint16(offset + 6, true) & 0x3fff,
      view.getUint16(offset + 8, true) & 0x3fff,
    ];
  }
  if (type === "VP8L" && size >= 5 && bytes[offset] === 0x2f) {
    const bits = view.getUint32(offset + 1, true);
    if (bits >>> 29 === 0)
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return null;
}

function validWebpFrame(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  end: number,
  canvas: number[],
) {
  if (offset + 16 > end) return false;
  const width = uint24(bytes, offset + 6) + 1;
  const height = uint24(bytes, offset + 9) + 1;
  if (
    uint24(bytes, offset) * 2 + width > canvas[0] ||
    uint24(bytes, offset + 3) * 2 + height > canvas[1]
  )
    return false;
  offset += 16;
  if (offset + 8 <= end && fourCC(bytes, offset) === "ALPH") {
    const size = view.getUint32(offset + 4, true);
    offset += 8 + size + (size & 1);
  }
  if (offset + 8 > end) return false;
  const size = view.getUint32(offset + 4, true);
  if (offset + 8 + size + (size & 1) !== end) return false;
  const dimensions = webpDimensions(
    bytes,
    view,
    offset + 8,
    size,
    fourCC(bytes, offset),
  );
  return dimensions?.[0] === width && dimensions?.[1] === height;
}

function sanitizeWebp(bytes: Uint8Array, view: DataView) {
  if (view.getUint32(4, true) !== bytes.length - 8) return null;
  const output = new Uint8Array(bytes.length);
  output.set(bytes.subarray(0, 12));
  let offset = 12,
    written = 12,
    hasImage = false,
    animated = false,
    hasAnimationHeader = false;
  let canvas: number[] | undefined;
  while (offset + 8 <= bytes.length) {
    const type = fourCC(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const data = offset + 8;
    const end = data + size + (size & 1);
    if (end > bytes.length) return null;
    if (type === "VP8X") {
      if (offset !== 12 || size !== 10) return null;
      canvas = [uint24(bytes, data + 4) + 1, uint24(bytes, data + 7) + 1];
      if (!validDimensions(canvas[0], canvas[1])) return null;
      animated = (bytes[data] & 0x02) !== 0;
    } else if (type === "VP8 " || type === "VP8L") {
      const dimensions = webpDimensions(bytes, view, data, size, type);
      if (
        animated ||
        hasImage ||
        !dimensions ||
        !validDimensions(dimensions[0], dimensions[1]) ||
        (canvas && (dimensions[0] !== canvas[0] || dimensions[1] !== canvas[1]))
      )
        return null;
      hasImage = true;
    } else if (type === "ANIM") {
      if (!animated || hasAnimationHeader || size !== 6) return null;
      hasAnimationHeader = true;
    } else if (type === "ANMF") {
      if (
        !canvas ||
        !hasAnimationHeader ||
        !validWebpFrame(bytes, view, data, data + size, canvas)
      )
        return null;
      hasImage = true;
    }
    if (type !== "EXIF" && type !== "XMP ") {
      output.set(bytes.subarray(offset, end), written);
      if (type === "VP8X") output[written + 8] &= ~0x0c;
      written += end - offset;
    }
    offset = end;
  }
  if (!hasImage || offset !== bytes.length) return null;
  new DataView(output.buffer).setUint32(4, written - 8, true);
  return output.subarray(0, written);
}

export function sanitizePhoto(
  bytes: Uint8Array,
  mime: string,
): Uint8Array | null {
  if (photoMime(bytes) !== mime) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  switch (mime) {
    case "image/jpeg":
      return sanitizeJpeg(bytes, view);
    case "image/png":
      return sanitizePng(bytes, view);
    case "image/webp":
      return sanitizeWebp(bytes, view);
    default:
      return null;
  }
}
export const kindLabels = {
  bin_with_cigarette_tray: "Rubbish bin with a cigarette tray",
  dedicated_cigarette_receptacle: "Dedicated cigarette receptacle",
  needs_identification: "Needs identification",
};

// A date-only observation uses midnight in Hong Kong, never a future UTC noon.
export function hongKongDate(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}
export function observationTimestamp(date: string) {
  return new Date(date + "T00:00:00+08:00").toISOString();
}
