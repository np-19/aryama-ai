export async function computeFileSha256(file: File): Promise<string | null> {
  if (typeof crypto === 'undefined' || !crypto.subtle?.digest || typeof file.arrayBuffer !== 'function') {
    return null;
  }
  try {
    const buffer = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}
