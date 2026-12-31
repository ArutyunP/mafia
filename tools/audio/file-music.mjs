/** Arguments for a file source. Loops overlap the end and beginning of an interior segment. */
export function fileMusicArgs(spec, source) {
  if (!spec.loop || !spec.crossfade) return ['-i', source, '-t', String(spec.seconds)];
  const overlap = spec.crossfade;
  const end = spec.seconds + overlap;
  if (overlap <= 0 || overlap >= spec.seconds / 2) throw new Error('Invalid music crossfade');
  const filters = [
    '[0:a]asplit=3[a][b][c]',
    `[a]atrim=start=${overlap}:end=${spec.seconds},asetpts=PTS-STARTPTS[mid]`,
    `[b]atrim=start=${spec.seconds}:end=${end},asetpts=PTS-STARTPTS[tail]`,
    `[c]atrim=start=0:end=${overlap},asetpts=PTS-STARTPTS[head]`,
    `[tail][head]acrossfade=d=${overlap}:c1=qsin:c2=qsin[seam]`,
    '[mid][seam]concat=n=2:v=0:a=1[out]',
  ].join(';');
  return ['-ss', String(spec.sourceStart ?? 0), '-i', source, '-filter_complex', filters, '-map', '[out]'];
}

/** Suppress codec-edge clicks after the longer musical overlap. */
export function musicLoudnessFilter(spec) {
  const normalise = `loudnorm=I=${spec.targetLufs ?? -21}:TP=-1.5:LRA=11`;
  if (!spec.loop || !spec.crossfade) return normalise;
  return `${normalise},afade=t=in:st=0:d=0.008,afade=t=out:st=${spec.seconds - 0.008}:d=0.008`;
}
