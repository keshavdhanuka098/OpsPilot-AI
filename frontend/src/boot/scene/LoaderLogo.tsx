import { memo, useId } from "react";
import { EmblemDefs, EmblemMarks } from "../../brand/Logo";
import { EMBLEM, GOLD_STOPS } from "../../brand/geometry";
import { HORIZONTAL_WIDTH, WORDMARK_AI, WORDMARK_OP, WORDMARK_X } from "../../brand/wordmark.generated";

const WM_W = HORIZONTAL_WIDTH - WORDMARK_X;

/**
 * The original OP monogram, drawn from the project's own geometry: a thin outline strokes itself in
 * (1–2.4s), then the metallic fill resolves. A single soft pulse plays at 5.9s.
 */
export const LoaderEmblem = memo(function LoaderEmblem({ className = "" }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  const { cx, cy, r, stemX, stemTop, stemBottom, bowl, strokeWidth: sw } = EMBLEM;
  const outline = { pathLength: 1, className: "ld-draw", fill: "none", stroke: "#E5D2A8", strokeWidth: 0.9, strokeLinecap: "round" as const };
  return (
    <svg viewBox={EMBLEM.viewBox} className={`overflow-visible ${className}`} aria-hidden="true">
      <defs>
        <EmblemDefs id={id} tone="gold" sw={sw} gap={EMBLEM.gap} />
      </defs>
      <g className="ld-logo-pulse">
        <g style={{ ["--d" as string]: "1s", ["--dur" as string]: "1.4s" }}>
          <circle cx={cx} cy={cy} r={r} mask={`url(#${id}-mr)`} {...outline} />
          <path d={`M${stemX} ${stemTop} V${stemBottom}`} {...outline} />
          <path d={bowl} mask={`url(#${id}-mb)`} {...outline} />
        </g>
        <g className="ld-in" style={{ ["--d" as string]: "1.9s" }}>
          <EmblemMarks id={id} paint={`url(#${id}-g)`} sw={sw} />
        </g>
      </g>
    </svg>
  );
});

/** The outlined OPSPILOT AI wordmark from the logo files, revealed left to right. */
export const LoaderWordmark = memo(function LoaderWordmark({ className = "" }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox={`-4 -50 ${WM_W + 8} 60`} className={className} role="img" aria-label="OpsPilot AI">
      <defs>
        <linearGradient id={`${id}-w`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={WM_W} y2="0">
          {GOLD_STOPS.map(([o, c]) => (
            <stop key={o} offset={o} stopColor={c} />
          ))}
        </linearGradient>
      </defs>
      <g fill={`url(#${id}-w)`} className="ld-reveal" style={{ ["--d" as string]: "1.9s", ["--dur" as string]: "1.3s" }}>
        <path d={WORDMARK_OP} />
        <path d={WORDMARK_AI} />
      </g>
    </svg>
  );
});
