import { useId } from "react";
import { EMBLEM, GOLD_STOPS } from "./geometry";
import {
  HORIZONTAL_WIDTH,
  WORDMARK_AI,
  WORDMARK_BASELINE,
  WORDMARK_OP,
  WORDMARK_X,
} from "./wordmark.generated";

export type LogoTone = "gold" | "mono";

type DefsProps = { id: string; tone: LogoTone; sw: number; gap: number };

/** Gradient + the two weave masks. Ids are namespaced so several logos can coexist on a page. */
export function EmblemDefs({ id, tone, sw, gap }: DefsProps) {
  const cut = sw + gap * 2;
  const { cx, cy, r, stemX, stemTop, stemBottom } = EMBLEM;
  return (
    <>
      {tone === "gold" && (
        <linearGradient
          id={`${id}-g`}
          gradientUnits="userSpaceOnUse"
          x1={EMBLEM.gradient.x1}
          y1={EMBLEM.gradient.y1}
          x2={EMBLEM.gradient.x2}
          y2={EMBLEM.gradient.y2}
        >
          {GOLD_STOPS.map(([o, c]) => (
            <stop key={o} offset={o} stopColor={c} />
          ))}
        </linearGradient>
      )}
      <mask id={`${id}-mr`} maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
        <rect width="120" height="120" fill="#fff" />
        <path d={`M${stemX} ${stemTop} V${stemBottom + 3}`} stroke="#000" strokeWidth={cut} fill="none" />
      </mask>
      <mask id={`${id}-mb`} maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
        <rect width="120" height="120" fill="#fff" />
        <circle cx={cx} cy={cy} r={r} stroke="#000" strokeWidth={cut} fill="none" />
        <rect width="120" height="44" fill="#fff" />
      </mask>
    </>
  );
}

type MarksProps = { id: string; paint: string; sw?: number };

export function EmblemMarks({ id, paint, sw = EMBLEM.strokeWidth }: MarksProps) {
  const { cx, cy, r, stemX, stemTop, stemBottom, bowl } = EMBLEM;
  return (
    <g fill="none" stroke={paint} strokeWidth={sw} strokeLinecap="butt" strokeLinejoin="miter">
      <circle cx={cx} cy={cy} r={r} mask={`url(#${id}-mr)`} />
      <path d={`M${stemX} ${stemTop} V${stemBottom}`} />
      <path d={bowl} mask={`url(#${id}-mb)`} />
    </g>
  );
}

type EmblemProps = {
  size?: number | string;
  tone?: LogoTone;
  className?: string;
  title?: string;
};

/** Standalone emblem. `mono` inherits `currentColor`. */
export function Emblem({ size = 48, tone = "gold", className, title = "OpsPilot AI" }: EmblemProps) {
  const id = useId().replace(/:/g, "");
  const sw = EMBLEM.strokeWidth;
  return (
    <svg
      viewBox={EMBLEM.viewBox}
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label={title}
    >
      <defs>
        <EmblemDefs id={id} tone={tone} sw={sw} gap={EMBLEM.gap} />
      </defs>
      <EmblemMarks id={id} paint={tone === "gold" ? `url(#${id}-g)` : "currentColor"} sw={sw} />
    </svg>
  );
}

type HorizontalProps = { height?: number; tone?: LogoTone; className?: string };

/** Main horizontal logo: emblem + outlined OPSPILOT AI wordmark. */
export function HorizontalLogo({ height = 32, tone = "gold", className }: HorizontalProps) {
  const id = useId().replace(/:/g, "");
  const paint = tone === "gold" ? `url(#${id}-g)` : "currentColor";
  const width = (HORIZONTAL_WIDTH / 100) * height;
  return (
    <svg
      viewBox={`0 0 ${HORIZONTAL_WIDTH} 100`}
      width={width}
      height={height}
      className={className}
      role="img"
      aria-label="OpsPilot AI"
    >
      <defs>
        <EmblemDefs id={id} tone={tone} sw={EMBLEM.strokeWidth} gap={EMBLEM.gap} />
      </defs>
      <g transform="translate(-10 -10.5)">
        <EmblemMarks id={id} paint={paint} />
      </g>
      <g transform={`translate(${WORDMARK_X} ${WORDMARK_BASELINE})`} fill={paint}>
        <path d={WORDMARK_OP} />
        <path d={WORDMARK_AI} />
      </g>
    </svg>
  );
}

/** Compact sidebar tile — heavier strokes so it holds up at 32–48px. */
export function SidebarLogo({ size = 40, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  const sw = 8;
  const k = 0.34;
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label="OpsPilot AI"
    >
      <defs>
        <EmblemDefs id={id} tone="gold" sw={sw} gap={EMBLEM.gap} />
      </defs>
      <rect x="0.5" y="0.5" width="47" height="47" rx="11" fill="#0B0D10" stroke="#292D32" />
      <g transform={`translate(${7 + 50 * k} ${7 + 50 * k}) scale(${k}) translate(-60 -60.5)`}>
        <EmblemMarks id={id} paint={`url(#${id}-g)`} sw={sw} />
      </g>
    </svg>
  );
}
