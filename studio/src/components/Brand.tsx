interface BrandMarkProps {
  size?: number;
  className?: string;
}

/** VLUU glyph: a bold V with a keychain/eye dot above the vertex. */
export function BrandMark({ size = 22, className }: BrandMarkProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4.8 7.4 12 19.4l7.2-12"
        stroke="currentColor"
        strokeWidth="2.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="5.4" r="1.75" fill="currentColor" />
    </svg>
  );
}

interface BrandProps {
  compact?: boolean;
}

export function Brand({ compact = false }: BrandProps) {
  return (
    <div className={`brand${compact ? ' brand--compact' : ''}`}>
      <span className="brand__mark" aria-hidden="true">
        <BrandMark size={21} />
      </span>
      <span className="brand__text">
        <span className="brand__name">VLUU</span>
        {!compact && <span className="brand__sub">Studio</span>}
      </span>
    </div>
  );
}
