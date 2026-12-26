/** Draws the app's logo as a PNG, so that it is there without the Mac too. */
export async function icon(size = 180) {
  const raw = new Uint8Array(size * (size * 3 + 1)), k = 180 / size;
  const inside = (x, y, cx, cy, r) => Math.min(1, Math.max(0, (r - Math.hypot(x - cx, y - cy)) / k + 0.5));
  for (let j = 0, o = 0; j < size; j++) {
    o++;
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) * k, y = (j + 0.5) * k, moon = inside(x, y, 88.5, 92.5, 61.5) * (1 - inside(x, y, 109, 74, 51)), t = Math.min(1, Math.max(0, (x + y - 90) / 165));
      const back = [24 - y * 0.1, 20 - y * 0.085, 32 - y * 0.13], front = [186 - 78 * t, 156 - 92 * t, 255 - 40 * t];
      for (let c = 0; c < 3; c++) raw[o++] = Math.round(back[c] + (front[c] - back[c]) * moon);
    }
  }
  const packed = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const head = new Uint8Array(13), v = new DataView(head.buffer); v.setUint32(0, size); v.setUint32(4, size); head[8] = 8; head[9] = 2;
  return new Uint8Array(await new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", packed), part("IEND", new Uint8Array())]).arrayBuffer());
}
function part(name, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer); let crc = -1;
  v.setUint32(0, data.length); out.set(new TextEncoder().encode(name), 4); out.set(data, 8);
  for (let i = 4; i < out.length - 4; i++) { crc ^= out[i]; for (let b = 0; b < 8; b++) crc = crc >>> 1 ^ (crc & 1 ? 0xedb88320 : 0); }
  v.setUint32(out.length - 4, ~crc >>> 0); return out;
}
