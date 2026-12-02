/** Positions on the time ruler. Reserve the last interval for the separate Live view. */
export function buildPositions(steps: readonly { at: number }[]): number[] {
  if (steps.length < 2) return steps.map(() => 0);
  const offsets = [0];
  for (let i = 1; i < steps.length; i++) {
    // Keep even two builds captured in the same millisecond individually reachable.
    offsets.push(offsets[i - 1]! + Math.max(1, steps[i]!.at - steps[i - 1]!.at));
  }
  const factor = (steps.length - 1) / offsets[offsets.length - 1]!;
  return offsets.map((offset, i) => i === offsets.length - 1 ? steps.length - 1 : offset * factor);
}

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function BuildTimeRuler(props: {
  times: readonly number[];
  positions: readonly number[];
  position: number;
  selectedIndex: number;
  width: number;
}) {
  const { times, positions, position, selectedIndex } = props;
  const width = Math.max(1, props.width);
  const pad = 9;
  const span = Math.max(0, width - 2 * pad);
  const x = (point: number) => pad + point / Math.max(1, times.length) * span;
  const playhead = x(position);
  let nextLabel = 0;
  return (
    <svg width="100%" height="64" viewBox={`0 0 ${width} 64`} aria-hidden="true"
      style={{ display: "block", fontFamily: "ui-monospace, monospace", fontSize: 12 }}>
      <rect width={width} height="64" rx="3" fill="#1d2228" />
      <path d={`M${pad} 35.5H${width - pad}`} stroke="#535e69" />
      <path d={`M${pad} 51.5H${width - pad}`} stroke="#3a444e" />
      {positions.map((point, i) => {
        const left = x(point);
        const labelLeft = i === 0 ? left : left - 30;
        const labeled = labelLeft >= nextLabel && labelLeft + 60 < width - 48;
        if (labeled) nextLabel = labelLeft + 74;
        const right = x(positions[i + 1] ?? times.length);
        const subdivisions = Math.max(1, Math.floor((right - left) / 14));
        return <g key={i}>
          {labeled && <text x={left} y="17" textAnchor={i === 0 ? "start" : "middle"} fill="#d1d8e0">
            {clock.format(times[i])}
          </text>}
          <path d={`M${left} 25V35`} stroke="#a1aeba" />
          {Array.from({ length: subdivisions - 1 }, (_, j) => {
            const tick = left + (right - left) * (j + 1) / subdivisions;
            return <path key={j} d={`M${tick} 31V35`} stroke="#616d79" />;
          })}
          <path d={`M${left} 46l5 5-5 5-5-5z`} fill={i === selectedIndex ? "#64bdff" : "#adbac7"} />
        </g>;
      })}
      <text x={width - pad} y="17" textAnchor="end" fill="#bcc6d0">Live</text>
      <path d={`M${width - pad} 25V35`} stroke="#a1aeba" />
      <path d={`M${playhead} 31V62`} stroke="#5cbcff" strokeWidth="2" />
      <path d={`M${playhead - 6} 22h12v7l-6 6-6-6z`} fill="#5cbcff" />
    </svg>
  );
}
