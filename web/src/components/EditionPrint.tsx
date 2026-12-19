// The two sizes have independent compositions so the sun is never cropped.
function ridge(lines: number, curve: (t: number) => string, ink: string) {
  const strokes = Array.from({ length: lines }, (_, index) => curve(index / lines));
  return (
    <g>
      <path d={strokes[0]} fill="var(--paper)" />
      <path d={strokes.join(" ")} fill="none" stroke={ink} strokeWidth="1" />
    </g>
  );
}

const landscape = (
  <div className="edition-print" aria-hidden="true">
    <svg viewBox="0 0 540 144" fill="none">
      <circle cx="376" cy="57" r="51" fill="var(--vermilion)" />
      {ridge(21, t => `M32 135 C132 135 186 ${42 + 93 * t} 238 ${42 + 93 * t}
        S370 135 511 135`, "#837b6c")}
      {ridge(23, t => `M130 135 C216 135 302 ${90 + 45 * t} 352 ${83 + 52 * t}
        S420 ${46 + 89 * t} 449 ${53 + 82 * t} S507 135 540 135`, "#35372e")}
      {ridge(17, t => `M0 135 C63 135 95 ${76 + 59 * t} 144 ${72 + 63 * t}
        C203 ${68 + 67 * t} 232 ${109 + 26 * t} 301 ${115 + 20 * t}
        S413 132 487 135`, "#ad4527")}
    </svg>
    <svg viewBox="0 0 144 96" fill="none">
      <circle cx="91" cy="36" r="31" fill="var(--vermilion)" />
      {ridge(11, t => `M8 90 C54 90 83 ${46 + 44 * t} 107 ${46 + 44 * t} S130 90 144 90`, "#35372e")}
      {ridge(8, t => `M0 90 C16 90 26 ${61 + 29 * t} 49 ${61 + 29 * t} S96 90 134 90`, "#ad4527")}
    </svg>
  </div>
);

export function EditionPrint() {
  return landscape;
}
