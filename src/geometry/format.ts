const formatterCache = new Map<number, Intl.NumberFormat>();

function bigFormatter(digits: number): Intl.NumberFormat {
  let f = formatterCache.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('en-US', {
      useGrouping: false,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formatterCache.set(digits, f);
  }
  return f;
}

/**
 * Coordinate formatter used across the inspector and status bar.
 * Normal values are shown with a fixed number of fractional digits (10 by default).
 * Extremely large doubles use exact-digit Intl formatting instead of exponent notation.
 * Values below the current display resolution become a clean zero at that precision; the
 * inspector separately exposes their scientific notation so tiny magnitudes are not lost.
 */
export function formatCoordinate(value: number, digits = 10): string {
  if (!Number.isFinite(value)) return String(value);
  if (Object.is(value, -0)) value = 0;
  const abs = Math.abs(value);
  if (abs >= 1e21) {
    return bigFormatter(digits).format(value).replace('-', '−');
  }
  if (abs !== 0 && abs < 0.5 * 10 ** -digits) value = 0;
  const s = value.toFixed(digits);
  return formatMinus(s);
}

export function formatMinus(s: string): string {
  return s.startsWith('-') ? `−${s.slice(1)}` : s;
}

export function formatNormal(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const s = Math.abs(value) < 5e-7 ? '0.000000' : value.toFixed(6);
  return formatMinus(s);
}

const countFormatter = new Intl.NumberFormat('en-US');

export function formatCount(value: number): string {
  return countFormatter.format(value);
}

/** Compact count for narrow tree rows: 1,002,528 → 100.3 万. */
export function formatCountCompact(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (value >= 1e5) return `${(value / 1e4).toFixed(1)} 万`;
  return formatCount(value);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatSignedCompact(value: number, digits = 3): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-3 || abs >= 1e6)) {
    return value.toExponential(digits).replace('e+', 'e');
  }
  const s = value.toFixed(digits);
  return formatMinus(s);
}

export function formatVector(vec: readonly number[], digits = 10, sep = ', '): string {
  return vec.map((v) => formatCoordinate(v, digits)).join(sep);
}

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return { r: 0.5, g: 0.5, b: 0.5 };
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255,
  };
}

export function rgbToHex({ r, g, b }: RGB): string {
  const to = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function safeFileName(s: string): string {
  return s.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'mesh';
}
