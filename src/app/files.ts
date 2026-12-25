// Saving and opening files in the browser.

export function download(name: string, data: string | Blob, type = 'application/octet-stream'): void {
  // A CSV gets a byte-order mark so Excel reads it as UTF-8 (else ° and accented names come out garbled).
  const blob = typeof data === 'string' ? new Blob(type === 'text/csv' ? ['\ufeff', data] : [data], { type: type === 'text/csv' ? 'text/csv;charset=utf-8' : type }) : data;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Latin-1 bytes for a PDF built as a string. */
export function latin1Blob(text: string, type: string): Blob {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
  return new Blob([bytes], { type });
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export const safeName = (name: string): string => name.replace(/[^\w\- ().]+/g, '_');
