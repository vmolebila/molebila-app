const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'application/json': 'json',
  'application/xml': 'xml',
  'application/gzip': 'gz',
  'application/octet-stream': 'bin',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/csv': 'csv',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
};

type Headers = { key: string; value: string }[];

const header = (h: Headers, name: string) => h.find((x) => x.key.toLowerCase() === name)?.value;

export function contentTypeOf(h: Headers): string {
  return (header(h, 'content-type') ?? 'application/octet-stream').split(';')[0].trim().toLowerCase();
}

/** Filename from Content-Disposition, else the URL path, else "response.<ext>". */
export function suggestFilename(h: Headers, url: string): string {
  const cd = header(h, 'content-disposition');
  const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  let name = m ? decodeURIComponent(m[1]) : '';
  const ext = EXT[contentTypeOf(h)] ?? 'bin';
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    } catch {
      /* ignore */
    }
  }
  if (!name) name = `response.${ext}`;
  else if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) name += `.${ext}`;
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Classic hex dump (offset, 16 hex bytes, ASCII) of at most `max` bytes. */
export function hexDump(bytes: Uint8Array, max = 4096): string {
  const n = Math.min(bytes.length, max);
  const lines: string[] = [];
  for (let i = 0; i < n; i += 16) {
    const chunk = bytes.subarray(i, Math.min(i + 16, n));
    const hex = Array.from(chunk, (b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = Array.from(chunk, (b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${i.toString(16).padStart(8, '0')}  ${hex.padEnd(47, ' ')}  ${ascii}`);
  }
  if (bytes.length > n) lines.push(`… ${bytes.length - n} more bytes (save to file to see all)`);
  return lines.join('\n');
}

export function saveBlob(data: BlobPart, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
