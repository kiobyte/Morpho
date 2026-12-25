/** Small repeatable randomness, so that the picture is the same every time. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/** The right half of a blue morpho, seen from above; the left one is its mirror image. */
const FORE_WING = 'M604 372 C634 250 742 116 930 92 C1006 84 1034 132 1012 206 C978 316 872 402 742 426 C680 436 624 414 604 372Z';
const HIND_WING = 'M602 392 C676 402 806 410 872 462 C940 520 924 622 850 664 C834 690 806 700 792 684 C716 676 664 610 636 536 C616 484 606 436 602 392Z';
const VEINS = [
  'M612 372 C700 290 820 180 962 112', 'M612 374 C716 312 860 226 1006 176', 'M612 378 C720 346 870 300 984 262',
  'M612 384 C714 376 830 360 918 330', 'M612 392 C700 400 780 408 826 398', 'M610 402 C700 424 820 448 902 498',
  'M610 408 C690 450 800 510 906 578', 'M610 412 C674 470 772 566 858 652', 'M610 418 C654 500 710 600 790 676',
];

/** A butterfly before an evening sky: even areas, fine lines and strong colours, all that tells formats apart. */
export function butterflyPicture(): string {
  const random = sequence(7);
  const lights = Array.from({ length: 34 }, () => {
    const [x, y, r] = [random() * 1200, random() * 800, 26 + random() * 92];
    const fill = ['#ffd9a0', '#ff9d6b', '#ffe9c9', '#f2677a'][Math.floor(random() * 4)];
    return `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(0)}" fill="${fill}" fill-opacity="${(0.1 + random() * 0.28).toFixed(2)}"/>`;
  }).join('');
  // Rows of scales, each a little lighter or darker than the next
  const scales: string[] = [];
  for (let row = 0; row < 66; row++) {
    for (let column = 0; column < 40; column++) {
      const x = 600 + column * 11 + (row % 2) * 5.5;
      const y = 80 + row * 9.4;
      const light = random();
      scales.push(`<path d="M${(x - 5.5).toFixed(1)} ${y.toFixed(1)}a5.5 8 0 0 0 11 0z" fill="${light > 0.5 ? '#ffffff' : '#04103f'}" fill-opacity="${(Math.abs(light - 0.5) * 0.42).toFixed(2)}"/>`);
    }
  }
  const spots = [[958, 128, 9], [986, 152, 7], [1000, 182, 6], [992, 214, 5], [968, 246, 5], [900, 520, 6], [908, 560, 6], [894, 600, 6], [866, 632, 5]]
    .map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#f4fbff" fill-opacity=".9"/>`)
    .join('');
  const wing = `
    <g clip-path="url(#wing)">
      <rect x="600" y="60" width="440" height="660" fill="url(#blue)"/>
      ${scales.join('')}
      <path d="M700 60 L880 60 L720 420 L620 420Z" fill="#c9f3ff" opacity=".26" filter="url(#soft)"/>
      <g fill="none" stroke="#05103c" stroke-width="2.4" stroke-opacity=".5">${VEINS.map((d) => `<path d="${d}"/>`).join('')}</g>
      <path d="${FORE_WING}" fill="none" stroke="#070b26" stroke-width="38" stroke-opacity=".92" filter="url(#edge)"/>
      <path d="${HIND_WING}" fill="none" stroke="#070b26" stroke-width="34" stroke-opacity=".92" filter="url(#edge)"/>
      ${spots}
    </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="800" viewBox="0 0 1200 800">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#ffcf8f"/><stop offset=".45" stop-color="#ff8f66"/><stop offset="1" stop-color="#c8385f"/>
    </linearGradient>
    <radialGradient id="blue" gradientUnits="userSpaceOnUse" cx="606" cy="392" r="470">
      <stop offset="0" stop-color="#0a1c78"/><stop offset=".14" stop-color="#1746f0"/><stop offset=".42" stop-color="#1f8dff"/>
      <stop offset=".62" stop-color="#46c7ff"/><stop offset=".8" stop-color="#1b52ee"/><stop offset="1" stop-color="#0a1150"/>
    </radialGradient>
    <filter id="blur"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="soft"><feGaussianBlur stdDeviation="30"/></filter>
    <filter id="edge"><feGaussianBlur stdDeviation="3"/></filter>
    <clipPath id="wing"><path d="${FORE_WING}"/><path d="${HIND_WING}"/></clipPath>
    <g id="half">${wing}</g>
  </defs>
  <rect width="1200" height="800" fill="url(#sky)"/>
  <g filter="url(#blur)">${lights}</g>
  <g opacity=".34" filter="url(#soft)" transform="translate(0 46)" fill="#5c1038">
    <path d="${FORE_WING}"/><path d="${HIND_WING}"/><g transform="matrix(-1 0 0 1 1200 0)"><path d="${FORE_WING}"/><path d="${HIND_WING}"/></g>
  </g>
  <use xlink:href="#half"/>
  <use xlink:href="#half" transform="matrix(-1 0 0 1 1200 0)"/>
  <g fill="none" stroke="#120d1f" stroke-width="4" stroke-linecap="round">
    <path d="M594 316 C580 262 556 214 520 184"/><path d="M606 316 C620 262 644 214 680 184"/>
  </g>
  <circle cx="519" cy="183" r="6" fill="#120d1f"/><circle cx="681" cy="183" r="6" fill="#120d1f"/>
  <path d="M600 306 C616 306 620 324 616 340 C624 360 624 396 614 420 C612 470 610 520 600 556 C590 520 588 470 586 420 C576 396 576 360 584 340 C580 324 584 306 600 306Z" fill="#17111f"/>
  <path d="M600 330 C606 350 606 400 602 440" fill="none" stroke="#5a6fb8" stroke-width="3" opacity=".6" stroke-linecap="round"/>
</svg>`;
}
