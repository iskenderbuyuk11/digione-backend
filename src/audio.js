// Validate actual Layer III frames, including MP3 files with ID3 metadata.
export function isMp3(buffer) {
  let start = 0;
  if (buffer.length >= 10 && buffer.toString("ascii", 0, 3) === "ID3") {
    if ([6, 7, 8, 9].some((i) => buffer[i] & 128)) return false;
    start =
      10 +
      ((buffer[6] << 21) | (buffer[7] << 14) | (buffer[8] << 7) | buffer[9]);
  }
  function frame(at) {
    if (
      at + 4 > buffer.length ||
      buffer[at] !== 255 ||
      (buffer[at + 1] & 224) !== 224
    )
      return null;
    const version = (buffer[at + 1] >> 3) & 3,
      layer = (buffer[at + 1] >> 1) & 3;
    const rate = (buffer[at + 2] >> 4) & 15,
      sample = (buffer[at + 2] >> 2) & 3;
    if (
      version === 1 ||
      layer !== 1 ||
      rate === 0 ||
      rate === 15 ||
      sample === 3
    )
      return null;
    const rates =
      version === 3
        ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
        : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const sampleRate =
      [44100, 48000, 32000][sample] /
      (version === 3 ? 1 : version === 2 ? 2 : 4);
    return {
      version,
      sample,
      size:
        Math.floor(
          ((version === 3 ? 144 : 72) * rates[rate] * 1000) / sampleRate,
        ) +
        ((buffer[at + 2] >> 1) & 1),
    };
  }
  for (let at = start; at < Math.min(start + 8192, buffer.length - 4); at++) {
    const first = frame(at);
    if (!first) continue;
    const second = frame(at + first.size);
    if (
      second &&
      first.version === second.version &&
      first.sample === second.sample &&
      at + first.size + second.size <= buffer.length
    )
      return true;
  }
  return false;
}
