const SIGNATURES: Record<string, (buffer: Buffer) => boolean> = {
  'image/jpeg': buffer =>
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff,
  'image/png': buffer =>
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': buffer =>
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP',
  'application/pdf': buffer =>
    buffer.length >= 5 &&
    buffer.toString('ascii', 0, 5) === '%PDF-',
};

export function matchesAllowedFileSignature(mimeType: string, buffer: Buffer): boolean {
  return SIGNATURES[mimeType]?.(buffer) ?? false;
}
export function isCanonicalBase64(value: string): boolean {
  if (!value || value.length % 4 !== 0) return false;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  return Buffer.from(value, 'base64').toString('base64') === value;
}
