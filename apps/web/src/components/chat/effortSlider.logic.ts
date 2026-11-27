import type { CSSProperties } from "react";

export const EFFORT_SLIDER_THUMB_RADIUS = 15;

export const EFFORT_SLIDER_PALETTES = {
  classic: ["#bfd993", "#b99a59", "#cf92b6"],
  amethyst: ["#93c5fd", "#a78bfa", "#c084fc"],
  glacier: ["#a7f3d0", "#67e8f9", "#60a5fa"],
  ember: ["#fde68a", "#fbbf24", "#fb7185"],
} as const satisfies Record<string, readonly [string, string, string]>;

export type EffortSliderPaletteId = keyof typeof EFFORT_SLIDER_PALETTES;
export type EffortSliderMaxEffect = "classic" | "ultracode";

export interface EffortSliderPreferences {
  readonly palette: EffortSliderPaletteId;
  readonly maxEffect: EffortSliderMaxEffect;
}

export const DEFAULT_EFFORT_SLIDER_PREFERENCES: EffortSliderPreferences = {
  palette: "classic",
  maxEffect: "classic",
};

const PREFERENCES_STORAGE_KEY = "t3code:effort-slider-preferences:v1";

const CLASSIC_LIGHT_TEXT_TRIPLES: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [65, 86, 33],
  [108, 78, 20],
  [137, 53, 95],
];

const CLASSIC_DARK_TEXT_TRIPLES: readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
] = [
  [191, 217, 147],
  [224, 194, 130],
  [234, 178, 208],
];

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function positionForIndex(index: number, count: number): number {
  if (count <= 1) return 1;
  return clamp01(index / (count - 1));
}

export function indexForPosition(position: number, count: number): number {
  if (count <= 1) return 0;
  return Math.round(clamp01(position) * (count - 1));
}

export function energyForPosition(position: number): number {
  return clamp01((position - 1 / 3) / (2 / 3));
}

export function knobOffsetCss(position: number, thumbRadius = EFFORT_SLIDER_THUMB_RADIUS): string {
  const pct = Math.round(clamp01(position) * 100000) / 1000;
  const inset = Math.round((thumbRadius - (2 * thumbRadius * pct) / 100) * 1000) / 1000;
  return `calc(${pct}% + ${inset}px)`;
}

export function hexToRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (!/^[0-9a-f]{6}$/i.test(clean)) return [191, 217, 147];
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export function mixRgb(
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  amount: number,
): string {
  const t = clamp01(amount);
  const r = Math.round(from[0] + (to[0] - from[0]) * t);
  const g = Math.round(from[1] + (to[1] - from[1]) * t);
  const b = Math.round(from[2] + (to[2] - from[2]) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

function interpolateTriples(
  position: number,
  triples: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
): string {
  const p = clamp01(position);
  if (p <= 1 / 3) return mixRgb(triples[0], triples[0], 0);
  if (p <= 2 / 3) return mixRgb(triples[0], triples[1], (p - 1 / 3) * 3);
  return mixRgb(triples[1], triples[2], (p - 2 / 3) * 3);
}

export function paletteColorAt(position: number, colors: readonly [string, string, string]): string {
  return interpolateTriples(position, [
    hexToRgb(colors[0]),
    hexToRgb(colors[1]),
    hexToRgb(colors[2]),
  ]);
}

export function effortTextColors(
  position: number,
  levelId: string | null | undefined,
  paletteId: EffortSliderPaletteId,
): { readonly light: string; readonly dark: string } | null {
  if (!levelId || levelId === "off" || levelId === "none") return null;
  if (paletteId === "classic") {
    return {
      light: interpolateTriples(position, CLASSIC_LIGHT_TEXT_TRIPLES),
      dark: interpolateTriples(position, CLASSIC_DARK_TEXT_TRIPLES),
    };
  }
  const rgbTriples = EFFORT_SLIDER_PALETTES[paletteId].map(hexToRgb) as [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  const lightTriples = rgbTriples.map(
    (c) => [Math.round(c[0] * 0.45), Math.round(c[1] * 0.45), Math.round(c[2] * 0.45)] as const,
  ) as [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  const darkTriples = rgbTriples.map(
    (c) =>
      [
        Math.round(c[0] + (255 - c[0]) * 0.6),
        Math.round(c[1] + (255 - c[1]) * 0.6),
        Math.round(c[2] + (255 - c[2]) * 0.6),
      ] as const,
  ) as [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ];
  return {
    light: interpolateTriples(position, lightTriples),
    dark: interpolateTriples(position, darkTriples),
  };
}

function starHash(index: number, salt: number): number {
  return ((Math.imul(index + 1, salt * 2654435761) >>> 8) % 1000) / 1000;
}

export type EffortSliderSparkleStyle = CSSProperties & {
  readonly "--spark-y": string;
  readonly "--spark-brightness": number;
  readonly "--spark-duration": string;
  readonly "--spark-delay": string;
};

// Keep 18 stable sparkle identities mounted so crossing energy thresholds never teleports phases.
export const EFFORT_SLIDER_SPARKLES: ReadonlyArray<EffortSliderSparkleStyle> = Array.from(
  { length: 18 },
  (_, index) => {
    const duration = 6 * (0.96 + 0.08 * starHash(index, 29));
    return {
      "--spark-y": `${8 + (((index * 7) % 18) / 17) * 84}%`,
      "--spark-brightness": 0.5 + 0.5 * starHash(index, 61),
      "--spark-duration": `${duration}s`,
      "--spark-delay": `${-(((index + 1) * 0.61803398875) % 1) * duration}s`,
    };
  },
);

export function starPlaybackRate(energy: number): number {
  return 6 / (6 - 3.6 * clamp01(energy));
}

function isPaletteId(value: unknown): value is EffortSliderPaletteId {
  return typeof value === "string" && Object.hasOwn(EFFORT_SLIDER_PALETTES, value);
}

function isMaxEffect(value: unknown): value is EffortSliderMaxEffect {
  return value === "classic" || value === "ultracode";
}

function normalizePreferences(raw: unknown): EffortSliderPreferences {
  if (typeof raw !== "object" || raw === null) return DEFAULT_EFFORT_SLIDER_PREFERENCES;
  const candidate = raw as { palette?: unknown; maxEffect?: unknown };
  const palette = isPaletteId(candidate.palette)
    ? candidate.palette
    : DEFAULT_EFFORT_SLIDER_PREFERENCES.palette;
  const maxEffect = isMaxEffect(candidate.maxEffect)
    ? candidate.maxEffect
    : DEFAULT_EFFORT_SLIDER_PREFERENCES.maxEffect;
  if (
    palette === DEFAULT_EFFORT_SLIDER_PREFERENCES.palette &&
    maxEffect === DEFAULT_EFFORT_SLIDER_PREFERENCES.maxEffect
  ) {
    return DEFAULT_EFFORT_SLIDER_PREFERENCES;
  }
  return { palette, maxEffect };
}

function readPreferencesFromStorage(): EffortSliderPreferences {
  if (typeof window === "undefined") return DEFAULT_EFFORT_SLIDER_PREFERENCES;
  try {
    const serialized = window.localStorage.getItem(PREFERENCES_STORAGE_KEY);
    if (!serialized) return DEFAULT_EFFORT_SLIDER_PREFERENCES;
    return normalizePreferences(JSON.parse(serialized));
  } catch {
    return DEFAULT_EFFORT_SLIDER_PREFERENCES;
  }
}

let cachedPreferences: EffortSliderPreferences | null = null;
const preferencesListeners = new Set<() => void>();

function emitPreferencesChange(): void {
  for (const listener of preferencesListeners) {
    listener();
  }
}

export function getEffortSliderPreferencesSnapshot(): EffortSliderPreferences {
  cachedPreferences ??= readPreferencesFromStorage();
  return cachedPreferences;
}

export function subscribeEffortSliderPreferences(listener: () => void): () => void {
  preferencesListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      preferencesListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== PREFERENCES_STORAGE_KEY) return;
    const next = readPreferencesFromStorage();
    const current = getEffortSliderPreferencesSnapshot();
    if (next.palette === current.palette && next.maxEffect === current.maxEffect) return;
    cachedPreferences = next;
    emitPreferencesChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    preferencesListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function updateEffortSliderPreferences(patch: Partial<EffortSliderPreferences>): void {
  const current = getEffortSliderPreferencesSnapshot();
  const next = normalizePreferences({
    palette: patch.palette ?? current.palette,
    maxEffect: patch.maxEffect ?? current.maxEffect,
  });
  if (next.palette === current.palette && next.maxEffect === current.maxEffect) return;
  cachedPreferences = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota/private-mode storage failures; in-memory state remains active.
    }
  }
  emitPreferencesChange();
}

export function resetEffortSliderPreferencesForTests(): void {
  cachedPreferences = DEFAULT_EFFORT_SLIDER_PREFERENCES;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(PREFERENCES_STORAGE_KEY);
    } catch {
      // Ignore storage failures in restricted environments.
    }
  }
  emitPreferencesChange();
}
