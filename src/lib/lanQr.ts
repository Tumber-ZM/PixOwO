// The only payload is an ASCII HTTP IPv4 URL, optionally with a one-use login fragment.
// QR version 4-L, byte mode, one block, mask 0. Four quiet modules are added by the SVG.
function product(a: number, b: number) {
  let result = 0;
  for (; b; b >>= 1) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
  }
  return result;
}

function codewords(url: string) {
  const bytes = new TextEncoder().encode(url);
  if (bytes.length > 78) throw new Error("局域网地址过长");
  const data = [0x40 | (bytes.length >> 4)];
  let tail = bytes.length << 4;
  for (const byte of bytes) {
    data.push((tail & 240) | (byte >> 4));
    tail = byte << 4;
  }
  data.push(tail & 240);
  for (let i = 0; data.length < 80; i++) data.push(i % 2 ? 0x11 : 0xec);

  // Version 4-L has 20 parity codewords in a single block.
  const generator = Array<number>(20).fill(0);
  generator[19] = 1;
  for (let i = 0, root = 1; i < 20; i++, root = product(root, 2)) {
    for (let j = 0; j < 20; j++) generator[j] = product(generator[j], root) ^ (generator[j + 1] ?? 0);
  }
  const parity = Array<number>(20).fill(0);
  for (const byte of data) {
    const lead = byte ^ parity[0];
    for (let i = 0; i < 20; i++) parity[i] = (parity[i + 1] ?? 0) ^ product(lead, generator[i]);
  }
  return data.concat(parity);
}

export function lanQr(url: string) {
  const words = codewords(url);
  const grid = Array.from({ length: 33 }, () => Array<number>(33).fill(-1));
  function target(x: number, y: number, radius: number) {
    for (let r = Math.max(0, y - radius); r <= Math.min(32, y + radius); r++) {
      for (let c = Math.max(0, x - radius); c <= Math.min(32, x + radius); c++) {
        const d = Math.max(Math.abs(x - c), Math.abs(y - r));
        grid[r][c] = Number(radius === 2 ? d !== 1 : d !== 4 && d !== 2);
      }
    }
  }
  target(3, 3, 4);
  target(29, 3, 4);
  target(3, 29, 4);
  target(26, 26, 2);
  for (let i = 8; i < 25; i++) grid[6][i] = grid[i][6] = 1 - i % 2;
  for (let i = 0; i < 15; i++) {
    const bit = (0x77c4 >> i) & 1;
    grid[i < 6 ? i : i < 8 ? i + 1 : i + 18][8] = bit;
    grid[8][i < 8 ? 32 - i : i === 8 ? 7 : 14 - i] = bit;
  }
  grid[25][8] = 1;
  let k = 0, up = true;
  for (let right = 32; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < 33; i++) {
      const y = up ? 32 - i : i;
      for (const x of [right, right - 1]) {
        if (grid[y][x] !== -1) continue;
        const value = ((words[k >> 3] ?? 0) >> (7 - k % 8)) & 1;
        grid[y][x] = value ^ Number((x + y) % 2 === 0);
        k++;
      }
    }
    up = !up;
  }
  return grid;
}
