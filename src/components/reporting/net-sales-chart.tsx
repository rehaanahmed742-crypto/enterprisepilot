"use client";

import * as React from "react";
import { cn } from "cn";

export interface NetSalesChartPoint {
  saleDate: string;
  netSalesMinor: number;
  formattedNetSales: string;
}

export interface NetSalesChartProps {
  points: readonly NetSalesChartPoint[];
  currencyCode: string;
  currencyMinorUnits: number;
}

interface NiceScale {
  min: number;
  max: number;
  ticks: number[];
}

const TOP_PCT = 6;
const BOTTOM_PCT = 94;
const SPAN_PCT = BOTTOM_PCT - TOP_PCT;

function computeNiceScale(valuesMajor: readonly number[], minorUnits: number): NiceScale {
  const rawMin = Math.min(0, ...valuesMajor);
  const rawMax = Math.max(0, ...valuesMajor);

  if (rawMin === 0 && rawMax === 0) {
    return {
      min: 0,
      max: 100,
      ticks: [0, 25, 50, 75, 100],
    };
  }

  const span = rawMax - rawMin;
  const targetIntervals = 4;
  const roughStep = span / targetIntervals;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const residual = roughStep / magnitude;

  let niceMult = 10;
  if (residual <= 1) niceMult = 1;
  else if (residual <= 2) niceMult = 2;
  else if (residual <= 2.5) niceMult = 2.5;
  else if (residual <= 5) niceMult = 5;

  let step = niceMult * magnitude;
  if (minorUnits === 0 && step < 1) {
    step = 1;
  }

  const minIdx = Math.floor(rawMin / step);
  const maxIdx = Math.ceil(rawMax / step);
  const ticks: number[] = [];

  for (let idx = minIdx; idx <= maxIdx; idx += 1) {
    const rawTick = Number((idx * step).toPrecision(12));
    ticks.push(Object.is(rawTick, -0) ? 0 : rawTick);
  }

  const min = ticks[0] ?? 0;
  const max = ticks[ticks.length - 1] ?? 100;
  return { min, max: max > min ? max : min + 1, ticks };
}

function formatYAxisTick(
  majorValue: number,
  currencyCode: string,
  minorUnits: number,
): string {
  const abs = Math.abs(majorValue);
  const useCompact = abs >= 1000;
  const hasFraction = !Number.isInteger(majorValue);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currencyCode,
      notation: useCompact ? "compact" : "standard",
      minimumFractionDigits: 0,
      maximumFractionDigits: useCompact ? 1 : hasFraction ? Math.min(2, minorUnits) : 0,
    }).format(majorValue);
  } catch {
    return `${currencyCode} ${majorValue}`;
  }
}

function toYPct(value: number, scale: NiceScale): number {
  const ratio = (value - scale.min) / (scale.max - scale.min);
  return TOP_PCT + (1 - ratio) * SPAN_PCT;
}

export function NetSalesChart({
  points,
  currencyCode,
  currencyMinorUnits,
}: NetSalesChartProps) {
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);
  const plotRef = React.useRef<HTMLDivElement>(null);

  const scaleFactor = 10 ** currencyMinorUnits;
  const valuesMajor = React.useMemo(
    () => points.map((p) => p.netSalesMinor / scaleFactor),
    [points, scaleFactor],
  );
  const scale = React.useMemo(
    () => computeNiceScale(valuesMajor, currencyMinorUnits),
    [valuesMajor, currencyMinorUnits],
  );

  const zeroYPct = toYPct(0, scale);
  const zeroSvgY = zeroYPct * 2;

  const latestIndex = points.length > 0 ? points.length - 1 : null;
  const displayedIndex =
    activeIndex !== null && activeIndex >= 0 && activeIndex < points.length
      ? activeIndex
      : latestIndex;
  const displayedPoint =
    displayedIndex !== null ? (points[displayedIndex] ?? null) : null;

  const peakPoint = React.useMemo(() => {
    let best: NetSalesChartPoint | null = null;
    for (const point of points) {
      if (!best || point.netSalesMinor > best.netSalesMinor) {
        best = point;
      }
    }
    return best;
  }, [points]);

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (points.length === 0) return;
    if (points.length === 1) {
      setActiveIndex(0);
      return;
    }
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (points.length - 1));
    setActiveIndex(idx);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (points.length === 0) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveIndex((prev) => {
        const current = prev ?? points.length - 1;
        return Math.max(0, current - 1);
      });
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      setActiveIndex((prev) => {
        const current = prev ?? 0;
        return Math.min(points.length - 1, current + 1);
      });
    } else if (event.key === "Escape") {
      setActiveIndex(null);
    }
  }

  const coords = React.useMemo(() => {
    if (points.length < 2) return [];
    return points.map((point, index) => {
      const xPct = (index / (points.length - 1)) * 100;
      const yPct = toYPct(point.netSalesMinor / scaleFactor, scale);
      return { xPct, yPct, point };
    });
  }, [points, scale, scaleFactor]);

  const polylinePoints = coords
    .map((c) => `${(c.xPct * 10).toFixed(2)},${(c.yPct * 2).toFixed(2)}`)
    .join(" ");

  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPoints =
    firstCoord && lastCoord
      ? `${(firstCoord.xPct * 10).toFixed(2)},${zeroSvgY.toFixed(2)} ${polylinePoints} ${(lastCoord.xPct * 10).toFixed(2)},${zeroSvgY.toFixed(2)}`
      : "";

  const activeCoord =
    activeIndex !== null && points.length >= 2 ? (coords[activeIndex] ?? null) : null;

  const singlePoint = points.length === 1 ? (points[0] ?? null) : null;
  const singleYPct = singlePoint
    ? toYPct(singlePoint.netSalesMinor / scaleFactor, scale)
    : zeroYPct;

  const firstPoint = points[0];
  const midPoint =
    points.length >= 5 ? points[Math.floor((points.length - 1) / 2)] : undefined;
  const lastPoint = points[points.length - 1];

  return (
    <div className="space-y-2.5">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs">
        {displayedPoint ? (
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className={cn(
                "size-2 shrink-0 rounded-full",
                activeIndex !== null ? "bg-brand" : "bg-faint",
              )}
            />
            <span className="text-muted-foreground">
              {activeIndex !== null ? "Selected" : "Latest"}:
            </span>
            <span className="font-mono text-foreground">{displayedPoint.saleDate}</span>
            <span className="font-semibold text-foreground ep-tabular">
              {displayedPoint.formattedNetSales}
            </span>
          </div>
        ) : (
          <span className="text-muted-foreground">
            Zero-baseline view · no daily sales recorded
          </span>
        )}
        {peakPoint && points.length >= 2 ? (
          <span className="text-faint ep-tabular">
            Peak {peakPoint.formattedNetSales} ({peakPoint.saleDate})
          </span>
        ) : null}
      </div>

      <div className="flex items-stretch gap-2">
        {/* Y-axis labels */}
        <div
          aria-hidden="true"
          className="relative h-[200px] w-14 shrink-0 select-none sm:w-16"
        >
          {points.length === 0 ? (
            <span
              className="absolute right-1 -translate-y-1/2 font-mono text-xs text-faint ep-tabular"
              style={{ top: `${BOTTOM_PCT}%` }}
            >
              {formatYAxisTick(0, currencyCode, currencyMinorUnits)}
            </span>
          ) : (
            scale.ticks.map((tick) => (
              <span
                key={tick}
                className="absolute right-1 -translate-y-1/2 font-mono text-xs text-faint ep-tabular"
                style={{ top: `${toYPct(tick, scale)}%` }}
              >
                {formatYAxisTick(tick, currencyCode, currencyMinorUnits)}
              </span>
            ))
          )}
        </div>

        {/* Plot canvas */}
        <div
          ref={plotRef}
          role="img"
          aria-label={
            points.length === 0
              ? "Daily net sales chart with no sales recorded in this period."
              : `Daily net sales chart across ${points.length} day${points.length === 1 ? "" : "s"}.`
          }
          tabIndex={points.length > 0 ? 0 : undefined}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setActiveIndex(null)}
          onKeyDown={handleKeyDown}
          className="relative h-[200px] min-w-0 flex-1 select-none focus-visible:rounded-md"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 200"
            preserveAspectRatio="none"
            className="block h-full w-full overflow-visible"
          >
            {/* Horizontal gridlines */}
            {points.length === 0 ? (
              <>
                {[20, 45, 70].map((pct) => (
                  <line
                    key={pct}
                    x1={0}
                    x2={1000}
                    y1={pct * 2}
                    y2={pct * 2}
                    stroke="#eef2f5"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                <line
                  x1={0}
                  x2={1000}
                  y1={BOTTOM_PCT * 2}
                  y2={BOTTOM_PCT * 2}
                  stroke="#cfd6de"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              </>
            ) : (
              scale.ticks.map((tick) => {
                const svgY = toYPct(tick, scale) * 2;
                const isZero = tick === 0;
                return (
                  <line
                    key={tick}
                    x1={0}
                    x2={1000}
                    y1={svgY}
                    y2={svgY}
                    stroke={isZero ? "#d6dde4" : "#eef2f5"}
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })
            )}

            {/* Multi-point area + straight 2px stroke */}
            {points.length >= 2 && (
              <>
                <polygon points={areaPoints} fill="#0f5b6e" fillOpacity={0.1} />
                <polyline
                  fill="none"
                  stroke="#0f5b6e"
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  points={polylinePoints}
                />
              </>
            )}

            {/* Single-point bar from zero baseline */}
            {singlePoint && (
              <rect
                x={476}
                width={48}
                y={Math.min(singleYPct, zeroYPct) * 2}
                height={Math.max(2, Math.abs(zeroYPct - singleYPct) * 2)}
                fill="#0f5b6e"
                fillOpacity={0.14}
              />
            )}
          </svg>

          {/* Empty state subtle centered note */}
          {points.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="rounded-md bg-surface/90 px-2.5 py-1 text-xs text-faint">
                No daily net sales recorded
              </span>
            </div>
          )}

          {/* Single-point crisp marker */}
          {singlePoint && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-surface"
              style={{ left: "50%", top: `${singleYPct}%` }}
            />
          )}

          {/* Interactive hover/focus crosshair + marker */}
          {activeCoord && (
            <>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-[6%] bottom-[6%] w-px bg-border"
                style={{ left: `${activeCoord.xPct}%` }}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand ring-2 ring-surface"
                style={{
                  left: `${activeCoord.xPct}%`,
                  top: `${activeCoord.yPct}%`,
                }}
              />
            </>
          )}
        </div>
      </div>

      {/* X-axis date labels */}
      {points.length === 1 && firstPoint ? (
        <div className="pl-16 text-center font-mono text-xs text-faint sm:pl-18">
          {firstPoint.saleDate}
        </div>
      ) : null}
      {points.length >= 2 && firstPoint && lastPoint ? (
        <div className="flex items-center justify-between gap-2 pl-16 font-mono text-xs text-faint sm:pl-18">
          <span>{firstPoint.saleDate}</span>
          {midPoint ? (
            <span className="hidden sm:inline">{midPoint.saleDate}</span>
          ) : null}
          <span>{lastPoint.saleDate}</span>
        </div>
      ) : null}
    </div>
  );
}
