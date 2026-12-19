const IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

const FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

const E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11,
  12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19, 20, 21, 20, 21,
  22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

const P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];

const PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

const PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4,
  26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40,
  51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

const S = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
    0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
    4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
    15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
    3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
    0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
    13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
    13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
    13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
    1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
    13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
    10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
    3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
    14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
    4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
    11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
    10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
    9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
    4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
    13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
    1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
    6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
    1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
    7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
    2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

const MAX_ENCRYPTED_URL_LEN = 2048;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_CDN_HOST = 'aac.saavncdn.com';
const BITRATE_VARIANTS = [
  { id: '_12', quality: '12kbps' },
  { id: '_48', quality: '48kbps' },
  { id: '_96', quality: '96kbps' },
  { id: '_160', quality: '160kbps' },
  { id: '_320', quality: '320kbps' },
];
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

const bitAt = (bytes, index) => (bytes[(index - 1) >> 3] >> (7 - ((index - 1) & 7))) & 1;

function permuteBytes(bytes, table) {
  let out = 0n;
  for (const pos of table) out = (out << 1n) | BigInt(bitAt(bytes, pos));
  return out;
}

function permuteBits(value, width, table) {
  let out = 0n;
  for (const pos of table) out = (out << 1n) | ((value >> BigInt(width - pos)) & 1n);
  return out;
}

export function deriveDesSubkeys(keyBytes) {
  if (!(keyBytes instanceof Uint8Array) || keyBytes.length !== 8) {
    throw new TypeError('DES key must be exactly 8 bytes');
  }
  const cd = permuteBytes(keyBytes, PC1);
  let c = cd >> 28n;
  let d = cd & 0xfffffffn;
  const subkeys = [];
  for (const shift of SHIFTS) {
    c = ((c << BigInt(shift)) | (c >> BigInt(28 - shift))) & 0xfffffffn;
    d = ((d << BigInt(shift)) | (d >> BigInt(28 - shift))) & 0xfffffffn;
    subkeys.push(permuteBits((c << 28n) | d, 56, PC2));
  }
  return subkeys;
}

const SAAVN_SUBKEYS = deriveDesSubkeys(Buffer.from('38346591', 'utf8'));

function feistel(right, subkey) {
  const expanded = permuteBits(right, 32, E) ^ subkey;
  let sboxOut = 0n;
  for (let i = 0; i < 8; i++) {
    const chunk = Number((expanded >> BigInt((7 - i) * 6)) & 0x3fn);
    const row = ((chunk >> 4) & 2) | (chunk & 1);
    const col = (chunk >> 1) & 15;
    sboxOut = (sboxOut << 4n) | BigInt(S[i][row * 16 + col]);
  }
  return permuteBits(sboxOut, 32, P);
}

/** Decrypt raw 8-byte aligned DES-ECB ciphertext bytes using derived subkeys. */
export function desEcbDecryptBytes(inputBytes, subkeys = SAAVN_SUBKEYS) {
  if (!(inputBytes instanceof Uint8Array) || inputBytes.length === 0 || inputBytes.length % 8 !== 0) {
    return null;
  }
  const output = new Uint8Array(inputBytes.length);
  for (let offset = 0; offset < inputBytes.length; offset += 8) {
    const block = permuteBytes(inputBytes.subarray(offset, offset + 8), IP);
    let left = block >> 32n;
    let right = block & 0xffffffffn;
    for (let round = 15; round >= 0; round--) {
      [left, right] = [right, left ^ feistel(right, subkeys[round])];
    }
    let finalBlock = permuteBits((right << 32n) | left, 64, FP);
    for (let i = 7; i >= 0; i--) {
      output[offset + i] = Number(finalBlock & 0xffn);
      finalBlock >>= 8n;
    }
  }
  return output;
}

/**
 * Decrypt a JioSaavn Base64 DES-ECB media URL with strict Base64 round-trip,
 * PKCS#7 padding, and fatal UTF-8 validation.
 */
export function decryptMediaUrl(encryptedBase64) {
  if (typeof encryptedBase64 !== 'string') return null;
  const trimmed = encryptedBase64.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_ENCRYPTED_URL_LEN ||
    trimmed.length % 4 !== 0 ||
    !STRICT_BASE64_RE.test(trimmed)
  ) {
    return null;
  }
  const input = Buffer.from(trimmed, 'base64');
  if (input.length === 0 || input.length % 8 !== 0 || input.toString('base64') !== trimmed) {
    return null;
  }
  const output = desEcbDecryptBytes(input, SAAVN_SUBKEYS);
  if (!output) return null;

  const pad = output[output.length - 1];
  if (pad < 1 || pad > 8 || pad > output.length) return null;
  for (let i = output.length - pad; i < output.length; i++) {
    if (output[i] !== pad) return null;
  }

  try {
    return utf8Decoder.decode(output.subarray(0, output.length - pad));
  } catch {
    return null;
  }
}

/**
 * Strictly validate an allowlisted JioSaavn CDN URL.
 * Requires https:, exact raw authority === 'aac.saavncdn.com', no userinfo,
 * no explicit port (including :443), no fragment, no whitespace/control chars,
 * and no backslash normalization.
 */
export function validateAllowedCdnUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  if (/[\u0000-\u001f\u007f\s\\#]/.test(rawUrl)) return null;
  const authorityMatch = rawUrl.match(/^https:\/\/([^/?#]+)(?:[/?]|$)/);
  if (!authorityMatch || authorityMatch[1] !== ALLOWED_CDN_HOST) return null;

  const parsed = URL.parse(rawUrl);
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    parsed.hostname !== ALLOWED_CDN_HOST ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.hash
  ) {
    return null;
  }
  return parsed;
}

function isTruthyFlag(value) {
  return value === true || value === 'true';
}

function inferQualityFromPath(pathname) {
  const match = pathname.match(/_(\d+)\.mp4$/i);
  return match ? `${match[1]}kbps` : '96kbps';
}

function rewriteUnsigned96Url(parsed, suffix) {
  const rewritten = new URL(parsed.href);
  rewritten.pathname = rewritten.pathname.replace(/_96(\.mp4)$/i, `${suffix}$1`);
  return validateAllowedCdnUrl(rewritten.href)?.href ?? null;
}

/**
 * Build Render-compatible downloadUrl entries from an encrypted media URL.
 * Never rewrites signed query-bearing URLs or paths lacking an unsigned _96.mp4 suffix.
 */
export function buildDownloadLinks(encryptedMediaUrl) {
  const decrypted = decryptMediaUrl(encryptedMediaUrl);
  const parsed = decrypted ? validateAllowedCdnUrl(decrypted) : null;
  if (!parsed) return [];

  if (!parsed.search && /_96\.mp4$/i.test(parsed.pathname)) {
    const links = [];
    for (const variant of BITRATE_VARIANTS) {
      const url = rewriteUnsigned96Url(parsed, variant.id);
      if (url) links.push({ quality: variant.quality, url });
    }
    return links;
  }

  return [{ quality: inferQualityFromPath(parsed.pathname), url: parsed.href }];
}

/**
 * Select ordered playback candidates (320 -> 160 -> 96 / original fallback)
 * from either a raw upstream song object or a normalized song object.
 */
export function selectAudioCandidates(song) {
  const candidates = [];
  const seen = new Set();
  const pushValid = (quality, rawUrl) => {
    const valid = validateAllowedCdnUrl(rawUrl);
    if (!valid || seen.has(valid.href)) return;
    seen.add(valid.href);
    candidates.push({ quality, url: valid.href });
  };

  const encrypted = song?.more_info?.encrypted_media_url;
  if (typeof encrypted === 'string' && encrypted.trim()) {
    const decrypted = decryptMediaUrl(encrypted);
    const parsed = decrypted ? validateAllowedCdnUrl(decrypted) : null;
    if (!parsed) return [];

    if (!parsed.search && /_96\.mp4$/i.test(parsed.pathname)) {
      if (isTruthyFlag(song?.more_info?.['320kbps'])) {
        pushValid('320kbps', rewriteUnsigned96Url(parsed, '_320'));
      }
      // Live song.getDetails omits more_info['160kbps'] on 320kbps tracks even when _160.mp4 exists on CDN.
      if (isTruthyFlag(song?.more_info?.['160kbps']) || isTruthyFlag(song?.more_info?.['320kbps'])) {
        pushValid('160kbps', rewriteUnsigned96Url(parsed, '_160'));
      }
      pushValid('96kbps', parsed.href);
      return candidates;
    }

    pushValid(inferQualityFromPath(parsed.pathname), parsed.href);
    return candidates;
  }

  if (Array.isArray(song?.downloadUrl)) {
    const sorted = [...song.downloadUrl]
      .filter((entry) => entry && typeof entry.url === 'string')
      .sort((a, b) => (Number.parseInt(b.quality, 10) || 0) - (Number.parseInt(a.quality, 10) || 0));
    for (const entry of sorted) {
      pushValid(typeof entry.quality === 'string' ? entry.quality : '96kbps', entry.url);
    }
  }

  return candidates;
}
