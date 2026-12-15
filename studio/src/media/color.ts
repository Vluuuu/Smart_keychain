export type Rgb = [number, number, number];

/** Parse '#rrggbb' (or '#rgb') into RGB bytes; falls back to black. */
export function parseHexColor(value: string): Rgb {
  const raw = value.trim();
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(raw);
  if (!match) return [0, 0, 0];
  const hex = match[1] as string;
  if (hex.length === 3) {
    return [
      parseInt((hex[0] as string) + (hex[0] as string), 16),
      parseInt((hex[1] as string) + (hex[1] as string), 16),
      parseInt((hex[2] as string) + (hex[2] as string), 16),
    ];
  }
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

export function normalizeHexColor(value: string, fallback = '#000000'): string {
  const match = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value.trim());
  if (!match) return fallback;
  const hex = (match[1] as string).toLowerCase();
  if (hex.length === 3) {
    return `#${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`;
  }
  return `#${hex}`;
}

export function rgbToHex([r, g, b]: Rgb): string {
  const part = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`;
}

export function isDarkColor(value: string): boolean {
  const [r, g, b] = parseHexColor(value);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}
