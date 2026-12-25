import appIconUrl from '../assets/app-icon.png';

export function BrandMark({ size = 30 }: { size?: number }) {
  return (
    <img
      src={appIconUrl}
      alt="Morpho"
      width={size}
      height={size}
      draggable={false}
      style={{ width: size, height: size }}
      className="inline-block shrink-0 object-contain"
    />
  );
}
