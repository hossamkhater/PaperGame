import React, { useId } from 'react';

export interface HkGamesLogoProps {
  size?: 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'h-8 w-8',
  md: 'h-10 w-10',
  lg: 'h-14 w-14',
};

const TEXT_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'text-xs',
  md: 'text-sm',
  lg: 'text-base',
};

export const HkGamesLogo: React.FC<HkGamesLogoProps> = ({
  size = 'sm',
  showWordmark = false,
  className = '',
}) => {
  const clipId = useId();
  return (
    <div
      data-testid="hk-games-logo"
      className={`inline-flex shrink-0 items-center gap-2 select-none ${className}`}
      aria-label="ألعاب HK"
    >
      <svg
        viewBox="0 0 64 64"
        className={`${SIZE_CLASSES[size]} shrink-0 drop-shadow-sm`}
        role="img"
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <rect x="4" y="4" width="56" height="52" rx="16" />
          </clipPath>
        </defs>

        {/* Subtle 3D bottom lip */}
        <rect x="4" y="8" width="56" height="52" rx="16" fill="#0055B8" />

        {/* Vivid sky-blue squircle base */}
        <rect x="4" y="4" width="56" height="52" rx="16" fill="#007BFF" />

        {/* Colorful playful Paper.io quadrants inside badge */}
        <g clipPath={`url(#${clipId})`}>
          <path d="M4 4 H36 L24 30 H4 Z" fill="#007BFF" />
          <path d="M36 4 H60 V28 L24 30 Z" fill="#FFD400" />
          <path d="M4 30 L30 28 L24 56 H4 Z" fill="#00C853" />
          <path d="M30 28 H60 V56 H24 Z" fill="#FF3B5C" />
          {/* Gloss highlight strip */}
          <path
            d="M10 9 H54 C54 14 48 16 32 16 C16 16 10 14 10 9 Z"
            fill="#FFFFFF"
            fillOpacity="0.32"
          />
        </g>

        {/* Crisp white outer frame */}
        <rect
          x="4"
          y="4"
          width="56"
          height="52"
          rx="16"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="3"
        />

        {/* Dark shadow offset behind HK monogram */}
        <g transform="translate(0, 2)" fill="#1E3A5F">
          {/* H */}
          <rect x="13" y="18" width="5.5" height="24" rx="2.75" />
          <rect x="25.5" y="18" width="5.5" height="24" rx="2.75" />
          <rect x="15" y="27.25" width="14" height="5.5" rx="2.5" />
          {/* K */}
          <rect x="35.5" y="18" width="5.5" height="24" rx="2.75" />
          <path
            d="M49.5 20.5 L40.5 30 L49.5 39.5"
            fill="none"
            stroke="#1E3A5F"
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        {/* Crisp white geometric HK monogram */}
        <g fill="#FFFFFF">
          {/* H */}
          <rect x="13" y="18" width="5.5" height="24" rx="2.75" />
          <rect x="25.5" y="18" width="5.5" height="24" rx="2.75" />
          <rect x="15" y="27.25" width="14" height="5.5" rx="2.5" />
          {/* K */}
          <rect x="35.5" y="18" width="5.5" height="24" rx="2.75" />
          <path
            d="M49.5 20.5 L40.5 30 L49.5 39.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="5.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>

      {showWordmark && (
        <span
          className={`rounded-xl border-2 border-[#007BFF]/25 bg-white px-2.5 py-0.5 font-black text-slate-900 shadow-xs ${TEXT_CLASSES[size]}`}
        >
          ألعاب HK
        </span>
      )}
    </div>
  );
};
