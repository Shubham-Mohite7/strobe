// Shared constants: grid size, simulator limits, logic-state codes and colours.

export const STDLIB_URL = "./stdlib/std.json";

// root matrix node id -> sim primitive id
export const GRID = 20;
export const MAX_NETS = 4096;
export const MAX_NODES = 4096;
export const MAX_MODULES = 256;
export const MAX_PROJECT_BYTES = 1_048_576;
export const MAX_MEMORY_WORDS = 131_072;
export const MAX_MEMORY_IMAGE_CHARS = 1_048_576;
export const MAX_U32 = 0xffff_ffff;
export const MAX_U64 = 0xffff_ffff_ffff_ffffn;
export const SWITCH_DRIVER_BASE = 10_000;

// High IDs avoid colliding with primitive IDs
export const STATE_ZERO = 0;
export const STATE_ONE = 1;
export const STATE_X = 2;
export const STATE_Z = 3;

export const MAX_NOTES = 512;
export const NOTE_MAX_CHARS = 2000;
export const NOTE_PAD = 8;
export const NOTE_LINE = 15;

export const STATE_COLORS = {
  [STATE_ZERO]: "#475569",
  [STATE_ONE]: "#22c55e",
  [STATE_X]: "#ef4444",
  [STATE_Z]: "#eab308",
};

export const SEVEN_SEGMENT_DIGITS = [
  "abcdef",
  "bc",
  "abdeg",
  "abcdg",
  "bcfg",
  "acdfg",
  "acdefg",
  "abc",
  "abcdefg",
  "abcdfg",
  "abcefg",
  "cdefg",
  "adef",
  "bcdeg",
  "adefg",
  "aefg",
];
export const SEVEN_SEGMENT_LINES = {
  a: [75, 28, 105, 28],
  b: [108, 32, 108, 62],
  c: [108, 72, 108, 102],
  d: [105, 106, 75, 106],
  e: [72, 102, 72, 72],
  f: [72, 62, 72, 32],
  g: [75, 67, 105, 67],
};
