/**
 * A small QR encoder: byte mode, error correction level M, versions 1 to 10
 * (up to 213 bytes), which is what a pairing link needs. Written here because
 * the pairing code must never travel to a QR service, and one screen does not
 * justify a dependency.
 *
 * Follows ISO/IEC 18004. The names below are the standard's.
 */

/** Per version: error-correction codewords per block, then blocks as [count, data codewords]. */
const LEVEL_M_BLOCKS: ReadonlyArray<{ ecPerBlock: number; groups: ReadonlyArray<readonly [number, number]> }> = [
  { ecPerBlock: 10, groups: [[1, 16]] },
  { ecPerBlock: 16, groups: [[1, 28]] },
  { ecPerBlock: 26, groups: [[1, 44]] },
  { ecPerBlock: 18, groups: [[2, 32]] },
  { ecPerBlock: 24, groups: [[2, 43]] },
  { ecPerBlock: 16, groups: [[4, 27]] },
  { ecPerBlock: 18, groups: [[4, 31]] },
  { ecPerBlock: 22, groups: [[2, 38], [2, 39]] },
  { ecPerBlock: 22, groups: [[3, 36], [2, 37]] },
  { ecPerBlock: 26, groups: [[4, 43], [1, 44]] },
];
const ALIGNMENT_CENTRES: ReadonlyArray<readonly number[]> = [
  [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

const MASKS: ReadonlyArray<(row: number, column: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let index = 0, value = 1; index < 255; index += 1) {
  EXP[index] = value;
  EXP[index + 255] = value;
  LOG[value] = index;
  value = value << 1 ^ (value & 0x80 ? 0x11d : 0);
}

const multiply = (a: number, b: number): number => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorCorrection(data: readonly number[], length: number): number[] {
  let generator = [1];
  for (let degree = 0; degree < length; degree += 1) {
    const next = Array.from({ length: generator.length + 1 }, () => 0);
    generator.forEach((coefficient, index) => {
      next[index] ^= coefficient;
      next[index + 1] ^= multiply(coefficient, EXP[degree]);
    });
    generator = next;
  }
  const remainder = [...data, ...Array.from({ length }, () => 0)];
  for (let index = 0; index < data.length; index += 1) {
    const factor = remainder[index];
    generator.forEach((coefficient, offset) => {
      remainder[index + offset] ^= multiply(coefficient, factor);
    });
  }
  return remainder.slice(data.length);
}

const dataCapacity = (version: number): number =>
  LEVEL_M_BLOCKS[version - 1].groups.reduce((total, [count, size]) => total + count * size, 0);

function encodeCodewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let bit = length - 1; bit >= 0; bit -= 1) {
      bits.push(value >> bit & 1);
    }
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  bytes.forEach((byte) => push(byte, 8));
  const capacity = dataCapacity(version) * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - bits.length % 8) % 8);
  const data: number[] = [];
  for (let index = 0; index < bits.length; index += 8) {
    data.push(Number.parseInt(bits.slice(index, index + 8).join(''), 2));
  }
  for (let pad = 0xec; data.length < capacity / 8; pad ^= 0xec ^ 0x11) {
    data.push(pad);
  }

  const { ecPerBlock, groups } = LEVEL_M_BLOCKS[version - 1];
  const blocks: number[][] = [];
  let offset = 0;
  for (const [count, size] of groups) {
    for (let block = 0; block < count; block += 1) {
      blocks.push(data.slice(offset, offset + size));
      offset += size;
    }
  }
  const corrections = blocks.map((block) => errorCorrection(block, ecPerBlock));
  const interleave = (parts: number[][]): number[] => {
    const longest = Math.max(...parts.map((part) => part.length));
    return Array.from({ length: longest }, (_, index) => parts.filter((part) => index < part.length).map((part) => part[index])).flat();
  };
  return [...interleave(blocks), ...interleave(corrections)];
}

/** Appends the BCH remainder the standard uses for format and version information. */
function withRemainder(value: number, generator: number, degree: number): number {
  let remainder = value << degree;
  const length = (number: number) => 32 - Math.clz32(number);
  while (length(remainder) > degree) {
    remainder ^= generator << (length(remainder) - length(generator));
  }
  return value << degree | remainder;
}

type Grid = { dark: boolean[][]; reserved: boolean[][] };

function drawFunctionPatterns(version: number): Grid {
  const size = version * 4 + 17;
  const dark = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const reserved = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const set = (row: number, column: number, value: boolean) => {
    if (row >= 0 && column >= 0 && row < size && column < size) {
      dark[row][column] = value;
      reserved[row][column] = true;
    }
  };

  for (let index = 0; index < size; index += 1) {
    set(6, index, index % 2 === 0);
    set(index, 6, index % 2 === 0);
  }
  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let row = -1; row <= 7; row += 1) {
      for (let column = -1; column <= 7; column += 1) {
        const ring = Math.max(Math.abs(row - 3), Math.abs(column - 3));
        set(top + row, left + column, ring !== 2 && ring <= 3);
      }
    }
  }
  const centres = ALIGNMENT_CENTRES[version - 1];
  const last = centres.at(-1);
  for (const row of centres) {
    for (const column of centres) {
      const isOnFinder = (row === 6 && (column === 6 || column === last)) || (row === last && column === 6);
      if (!isOnFinder) {
        for (let y = -2; y <= 2; y += 1) {
          for (let x = -2; x <= 2; x += 1) {
            set(row + y, column + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
          }
        }
      }
    }
  }
  // Format information is written once the mask is known; its place is taken now.
  for (let index = 0; index < 9; index += 1) {
    reserved[8][index] = true;
    reserved[index][8] = true;
    if (index < 8) {
      reserved[8][size - 1 - index] = true;
      reserved[size - 1 - index][8] = true;
    }
  }
  if (version >= 7) {
    const information = withRemainder(version, 0x1f25, 12);
    for (let bit = 0; bit < 18; bit += 1) {
      const value = (information >> bit & 1) === 1;
      const near = Math.floor(bit / 3);
      const far = size - 11 + bit % 3;
      set(near, far, value);
      set(far, near, value);
    }
  }
  return { dark, reserved };
}

function drawFormat(dark: boolean[][], mask: number): void {
  const size = dark.length;
  // Level M is 00, so the five bits are the mask alone.
  const information = withRemainder(mask, 0x537, 10) ^ 0x5412;
  for (let bit = 0; bit < 15; bit += 1) {
    const value = (information >> bit & 1) === 1;
    if (bit < 6) {
      dark[bit][8] = value;
    } else if (bit < 8) {
      dark[bit + 1][8] = value;
    } else {
      dark[size - 15 + bit][8] = value;
    }
    if (bit < 8) {
      dark[8][size - 1 - bit] = value;
    } else if (bit === 8) {
      dark[8][7] = value;
    } else {
      dark[8][14 - bit] = value;
    }
  }
  dark[size - 8][8] = true;
}

function placeCodewords(grid: Grid, codewords: readonly number[], mask: number): boolean[][] {
  const size = grid.dark.length;
  const dark = grid.dark.map((row) => [...row]);
  let bit = 0;
  let isUpward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) {
      right -= 1;
    }
    for (let step = 0; step < size; step += 1) {
      const row = isUpward ? size - 1 - step : step;
      for (const column of [right, right - 1]) {
        if (!grid.reserved[row][column]) {
          const value = (codewords[bit >> 3] ?? 0) >> (7 - bit % 8) & 1;
          dark[row][column] = (value === 1) !== MASKS[mask](row, column);
          bit += 1;
        }
      }
    }
    isUpward = !isUpward;
  }
  drawFormat(dark, mask);
  return dark;
}

/** The standard's four penalties; the mask with the lowest total scans best. */
function penalty(dark: boolean[][]): number {
  const size = dark.length;
  let score = 0;
  let darkCount = 0;
  const lines = [
    ...dark,
    ...Array.from({ length: size }, (_, column) => dark.map((row) => row[column])),
  ];
  for (const line of lines) {
    let run = 1;
    for (let index = 1; index <= size; index += 1) {
      if (index < size && line[index] === line[index - 1]) {
        run += 1;
      } else {
        score += run >= 5 ? run - 2 : 0;
        run = 1;
      }
    }
    const text = line.map((value) => (value ? '1' : '0')).join('');
    for (const pattern of ['10111010000', '00001011101']) {
      for (let at = text.indexOf(pattern); at >= 0; at = text.indexOf(pattern, at + 1)) {
        score += 40;
      }
    }
  }
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const value = dark[row][column];
      darkCount += value ? 1 : 0;
      if (
        row + 1 < size && column + 1 < size
        && value === dark[row + 1][column] && value === dark[row][column + 1] && value === dark[row + 1][column + 1]
      ) {
        score += 3;
      }
    }
  }
  return score + Math.floor(Math.abs(darkCount / (size * size) * 100 - 50) / 5) * 10;
}

/** Encodes text as rows of modules, true for dark. Throws when it does not fit. */
export function encodeQrCode(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  const version = LEVEL_M_BLOCKS.findIndex((_, index) =>
    bytes.length + (index + 1 < 10 ? 2 : 3) <= dataCapacity(index + 1)) + 1;
  if (version === 0) {
    throw new Error('The text is too long for a QR code.');
  }
  const grid = drawFunctionPatterns(version);
  const codewords = encodeCodewords(bytes, version);
  return MASKS
    .map((_, mask) => placeCodewords(grid, codewords, mask))
    .reduce((best, candidate) => (penalty(candidate) < penalty(best) ? candidate : best));
}
