import appIconUrl from '../assets/app-icon.png';

/**
 * Official Morpho Flowing-M app icon (rendered from M-06-Flow.ico 256px lossless frame).
 */
export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <img
      src={appIconUrl}
      alt="Morpho"
      width={size}
      height={size}
      draggable={false}
      style={{ width: size, height: size }}
      className="inline-block shrink-0 select-none object-contain drop-shadow-[0_1px_2px_rgba(15,23,42,0.16)] dark:drop-shadow-[0_0_1px_rgba(255,255,255,0.34)]"
    />
  );
}
