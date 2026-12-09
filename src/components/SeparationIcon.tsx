/**
 * The eye-spacing buttons' icon, after the photographer's sketch: two picture
 * frames with an arrow over each. `in` (closer together): the frames sit close
 * and the arrows point at the gap between them. `out` (farther apart): the
 * frames sit wide and the arrows point away from each other.
 *
 * White frames and dark arrows, each with a contrasting halo, so the icon
 * reads on bright and dark photos alike.
 */
export function SeparationIcon({ direction, className }: { direction: 'in' | 'out'; className?: string }) {
  const inward = direction === 'in';
  // Frames: 18 wide, 13 tall, on a 52 x 26 canvas.
  const frames = inward ? [6, 28] : [2, 32];
  // Arrows above the frames: tail -> tip.
  const arrows = inward
    ? [
        { tail: 14, tip: 24 },
        { tail: 38, tip: 28 },
      ]
    : [
        { tail: 17, tip: 5 },
        { tail: 35, tip: 47 },
      ];
  const arrowPath = arrows
    .map(({ tail, tip }) => {
      const back = tip > tail ? -3.2 : 3.2;
      return `M${tail} 5 H${tip} M${tip + back} 2 L${tip} 5 L${tip + back} 8`;
    })
    .join(' ');
  const framePaths = frames.map((x) => ({ x, y: 11, width: 18, height: 13, rx: 3.5 }));

  return (
    <svg viewBox="0 0 52 26" className={className} aria-hidden focusable="false">
      {/* Halos first, then the strokes on top. */}
      {framePaths.map((f) => (
        <rect key={`h${f.x}`} {...f} fill="rgba(0,0,0,0.35)" stroke="black" strokeOpacity={0.6} strokeWidth={3.6} />
      ))}
      {framePaths.map((f) => (
        <rect key={f.x} {...f} fill="none" stroke="white" strokeWidth={1.8} />
      ))}
      <path d={arrowPath} fill="none" stroke="white" strokeWidth={3.8} strokeLinecap="round" strokeLinejoin="round" />
      <path d={arrowPath} fill="none" stroke="#111" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
