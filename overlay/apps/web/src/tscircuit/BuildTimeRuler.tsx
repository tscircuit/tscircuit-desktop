import { useState } from "react";
import { observeResize } from "~/lib/observeResize";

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

export const timelineClock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

function timeTicks(times: readonly number[], end: number, width: number) {
  const first = times[0] ?? 0;
  const duration = (times.at(-1) ?? first) - first;
  const ideal = duration / Math.max(1, Math.floor((end - 9) / 96));
  const spacing = [1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000,
    600000, 900000, 1800000, 3600000, 10800000, 21600000, 43200000, 86400000]
    .find((interval) => interval >= ideal) ?? Math.ceil(ideal / 86400000) * 86400000;
  const ticks = [{ x: 9, time: first }];
  if (duration <= 0) return ticks;
  for (let time = Math.ceil(first / spacing) * spacing; time <= first + duration; time += spacing) {
    const x = 9 + (time - first) / duration * (end - 9);
    if (x - ticks[ticks.length - 1]!.x >= 80 && x < width - 60) ticks.push({ x, time });
  }
  return ticks;
}

export function BuildTimeRuler(props: {
  times: readonly number[];
  positions: readonly number[];
  position: number;
  selectedIndex: number;
}) {
  const { times, positions, position, selectedIndex } = props;
  const [width, setWidth] = useState(640);
  const [measure] = useState(() => (element: SVGSVGElement | null) => {
    if (!element) return;
    const update = () => setWidth(Math.max(1, element.getBoundingClientRect().width));
    update();
    return observeResize([element], update);
  });
  const x = (point: number) => 9 + point / Math.max(1, times.length) * Math.max(0, width - 18);
  const live = x(times.length);
  const end = x(positions.at(-1) ?? 0);
  const playhead = x(position);
  const ticks = timeTicks(times, end, width);
  return (
    <svg ref={measure} width="100%" height="68" viewBox={`0 0 ${width} 68`} aria-hidden="true"
      style={{ display: "block", fontFamily: "ui-monospace, monospace", fontSize: 12 }}>
      <rect width={width} height="68" rx="3" fill="var(--color-zinc-900)" />
      <rect y="38" width={width} height="28" fill="var(--color-zinc-800)" />
      <path d={`M9 38.5H${end}`} stroke="var(--color-sky-500)" strokeWidth="2" />
      {ticks.map(({ x: left, time }, i) => {
        const right = ticks[i + 1]?.x ?? end;
        const divisions = Math.max(1, Math.round((right - left) / 13));
        return <g key={time}>
          <text x={left} y="16" textAnchor={i === 0 ? "start" : "middle"} fill="var(--color-zinc-200)">
            {timelineClock.format(time)}
          </text>
          <path d={`M${left} 22V34`} stroke="var(--color-zinc-400)" />
          {Array.from({ length: divisions - 1 }, (_, j) => {
            const tick = left + (right - left) * (j + 1) / divisions;
            return <path key={tick} d={`M${tick} 29V34`} stroke="var(--color-zinc-600)" />;
          })}
        </g>;
      })}
      <text x={live} y="16" textAnchor="end" fill="var(--color-zinc-300)">Live</text>
      {positions.map((point, i) => <path key={point} d={`M${x(point)} 47l5 5-5 5-5-5z`}
        fill={i === selectedIndex ? "var(--color-white)" : "var(--color-zinc-400)"} />)}
      <path d={`M${playhead} 25V67`} stroke="var(--color-red-500)" strokeWidth="2" />
      <path d={`M${playhead - 6} 19h12v8l-6 6-6-6z`} fill="var(--color-red-500)" />
    </svg>
  );
}
