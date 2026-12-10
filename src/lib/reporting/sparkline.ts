/** Pure inline-SVG sparkline points; no chart library. */
export function sparklinePoints(
  values: readonly number[],
  width = 560,
  height = 80,
  padding = 4,
): string {
  if (values.length === 0) return "";
  if (values.length === 1) {
    const y = height / 2;
    return `${padding},${y} ${width - padding},${y}`;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const innerW = width - padding * 2;
  const innerH = height - padding * 2;
  return values
    .map((v, i) => {
      const x = padding + (i / (values.length - 1)) * innerW;
      const y = span === 0 ? height / 2 : padding + (1 - (v - min) / span) * innerH;
      return `${round(x)},${round(y)}`;
    })
    .join(" ");
}

function round(n: number): string {
  return Number(n.toFixed(1)).toString();
}
