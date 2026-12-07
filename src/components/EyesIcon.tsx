/**
 * A pair of eyes looking inward (converge: the pictures move closer
 * together) or outward (diverge: they move apart), with a small arrow in
 * each eye showing the direction. Drawn after the photographer's sketch.
 */
export function EyesIcon({ direction, className }: { direction: 'in' | 'out'; className?: string }) {
  // Pupils sit toward the nose (in) or toward the temples (out); the arrow
  // sits in the free side of each eye and points the same way.
  const inward = direction === 'in';
  const eyes = [
    { cx: 13, look: inward ? 1 : -1 },
    { cx: 39, look: inward ? -1 : 1 },
  ];
  return (
    <svg viewBox="0 0 52 22" className={className} aria-hidden focusable="false">
      {eyes.map(({ cx, look }) => {
        const pupilX = cx - look * 3.6;
        // Arrow from beside the pupil toward the eye's corner.
        const tail = cx + look * 1.6;
        const tip = cx + look * 9.6;
        return (
          <g key={cx}>
            <path
              d={`M${cx - 12.5} 11 Q${cx} -3 ${cx + 12.5} 11 Q${cx} 25 ${cx - 12.5} 11 Z`}
              fill="white"
              stroke="black"
              strokeOpacity={0.55}
              strokeWidth={0.8}
            />
            <circle cx={pupilX} cy={11} r={4.4} fill="#1a1a1a" />
            <circle cx={pupilX - 1.2} cy={9.4} r={1.1} fill="white" />
            <path
              d={`M${tail} 11 H${tip} M${tip - look * 3} 8 L${tip} 11 L${tip - look * 3} 14`}
              fill="none"
              stroke="#dc2626"
              strokeWidth={2.2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        );
      })}
    </svg>
  );
}
