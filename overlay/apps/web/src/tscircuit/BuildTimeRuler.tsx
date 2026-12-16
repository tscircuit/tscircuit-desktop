import { useState } from "react";
import { observeResize } from "~/lib/observeResize";

export function elapsedTime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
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
  const x = (point: number) =>
    9 + (point / Math.max(1, times.length - 1)) * Math.max(0, width - 18);
  const end = x(positions.at(-1) ?? 0);
  const playhead = x(position);
  const first = times[0] ?? 0;
  const lastIndex = positions.length - 1;
  const spacing = end - 9;
  const labelStride = Math.max(1, Math.ceil((104 * lastIndex) / Math.max(1, spacing)));
  return (
    <svg
      ref={measure}
      width="100%"
      height="68"
      viewBox={`0 0 ${width} 68`}
      aria-hidden="true"
      style={{ display: "block", fontFamily: "ui-monospace, monospace", fontSize: 12 }}
    >
      <rect width={width} height="68" rx="3" fill="var(--color-zinc-900)" />
      <rect y="38" width={width} height="28" fill="var(--color-zinc-800)" />
      <path d={`M9 38.5H${end}`} stroke="var(--color-sky-500)" strokeWidth="2" />
      {positions.map((point, i) => {
        const left = x(point);
        const next = positions[i + 1];
        const right = next === undefined ? left : x(next);
        const divisions = Math.max(1, Math.round((right - left) / 13));
        const isLast = i === lastIndex;
        const showLabel =
          i === 0 ||
          (isLast && width >= 155) ||
          (i % labelStride === 0 && i <= lastIndex - labelStride);
        return (
          <g key={point}>
            {showLabel && (
              <text
                x={left}
                y="16"
                textAnchor={i === 0 ? "start" : isLast ? "end" : "middle"}
                fill="var(--color-zinc-200)"
              >
                {elapsedTime(times[i]! - first)}
              </text>
            )}
            <path d={`M${left} 22V34`} stroke="var(--color-zinc-400)" />
            {Array.from({ length: divisions - 1 }, (_, j) => {
              const tick = left + ((right - left) * (j + 1)) / divisions;
              return <path key={tick} d={`M${tick} 29V34`} stroke="var(--color-zinc-600)" />;
            })}
            <path
              d={`M${left} 47l5 5-5 5-5-5z`}
              fill={i === selectedIndex ? "var(--color-white)" : "var(--color-zinc-400)"}
            />
          </g>
        );
      })}
      <path d={`M${playhead} 25V67`} stroke="var(--color-red-500)" strokeWidth="2" />
      <path d={`M${playhead - 6} 19h12v8l-6 6-6-6z`} fill="var(--color-red-500)" />
    </svg>
  );
}
