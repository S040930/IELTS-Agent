/** Recognizes the MP3 files produced by the browser recorder. */
export function isMp3(bytes: Buffer): boolean {
  if (bytes.length < 256) return false;
  if (bytes.subarray(0, 3).toString("ascii") === "ID3") return true;
  return bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0;
}
