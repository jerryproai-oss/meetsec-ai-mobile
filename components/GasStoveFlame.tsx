import React, { useId } from 'react';

interface GasStoveFlameProps {
  /** Size preset: 'compact' for active countdown card, 'large' for OLED dark overlay */
  size?: 'compact' | 'large';
  className?: string;
}

interface FlameJetSpec {
  id: string;
  /** Bottom anchor X in 280x210 viewBox */
  x: number;
  /** Bottom anchor Y in 280x210 viewBox */
  y: number;
  scaleX: number;
  scaleY: number;
  tiltDeg: number;
  durationSec: number;
  delaySec: number;
  opacity?: number;
}

const FLAME_JETS: FlameJetSpec[] = [
  // Outer back-arc jets
  { id: 'far-left', x: 74, y: 147, scaleX: 0.72, scaleY: 0.76, tiltDeg: -14, durationSec: 1.35, delaySec: 0.1, opacity: 0.9 },
  { id: 'mid-left', x: 93, y: 138, scaleX: 0.84, scaleY: 0.9, tiltDeg: -8, durationSec: 1.2, delaySec: 0.45, opacity: 0.94 },
  { id: 'inner-left', x: 115, y: 128, scaleX: 0.94, scaleY: 1.05, tiltDeg: -3, durationSec: 1.45, delaySec: 0.2, opacity: 0.97 },
  { id: 'inner-right', x: 165, y: 128, scaleX: 0.94, scaleY: 1.05, tiltDeg: 3, durationSec: 1.4, delaySec: 0.65, opacity: 0.97 },
  { id: 'mid-right', x: 187, y: 138, scaleX: 0.84, scaleY: 0.9, tiltDeg: 8, durationSec: 1.25, delaySec: 0.35, opacity: 0.94 },
  { id: 'far-right', x: 206, y: 149, scaleX: 0.72, scaleY: 0.76, tiltDeg: 14, durationSec: 1.5, delaySec: 0.8, opacity: 0.9 },
  // Center hero front jet
  { id: 'center', x: 140, y: 140, scaleX: 1.06, scaleY: 1.1, tiltDeg: 0, durationSec: 1.15, delaySec: 0, opacity: 1 },
];

/**
 * Animated dual-tone blue/amber gas stove burner SVG matching the Cooking Guard stove motif.
 */
const GasStoveFlame: React.FC<GasStoveFlameProps> = ({ size = 'large', className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const blueGradId = `gasBlue-${uid}`;
  const tipGradId = `gasTip-${uid}`;
  const coreGradId = `gasCore-${uid}`;
  const stoveTopGradId = `stoveTop-${uid}`;
  const burnerGradId = `burner-${uid}`;

  const sizeClass =
    size === 'compact'
      ? 'w-48 h-36 sm:w-56 sm:h-40'
      : 'w-60 h-44 sm:w-72 sm:h-52';

  return (
    <div
      className={`relative flex items-center justify-center select-none pointer-events-none ${sizeClass} ${className}`}
      aria-hidden="true"
    >
      <style>{`
        @keyframes gasJetFlicker-${uid} {
          0% { transform: scaleY(0.92) scaleX(1.03) skewX(-2deg); }
          50% { transform: scaleY(1.07) scaleX(0.96) skewX(2deg); }
          100% { transform: scaleY(0.96) scaleX(1.02) skewX(-1deg); }
        }
        @keyframes gasHaloPulse-${uid} {
          0%, 100% { opacity: 0.38; transform: scale(0.96); }
          50% { opacity: 0.68; transform: scale(1.06); }
        }
        @keyframes gasSparkRise-${uid} {
          0% { transform: translateY(0px) scale(0.9); opacity: 0; }
          25% { opacity: 0.85; }
          100% { transform: translateY(-22px) scale(0.35); opacity: 0; }
        }
      `}</style>

      {/* Ambient blue gas glow beneath burner jets */}
      <div
        className="absolute top-[22%] w-[58%] h-[34%] rounded-full bg-sky-500/35 blur-2xl"
        style={{ animation: `gasHaloPulse-${uid} 1.8s ease-in-out infinite` }}
      />

      <svg
        viewBox="0 0 280 210"
        className="w-full h-full overflow-visible drop-shadow-[0_6px_22px_rgba(14,165,233,0.28)]"
      >
        <defs>
          <linearGradient id={blueGradId} x1="50%" y1="100%" x2="50%" y2="0%">
            <stop offset="0%" stopColor="#1d4ed8" />
            <stop offset="55%" stopColor="#0ea5e9" />
            <stop offset="100%" stopColor="#38bdf8" />
          </linearGradient>

          <linearGradient id={tipGradId} x1="50%" y1="100%" x2="50%" y2="0%">
            <stop offset="0%" stopColor="#ea580c" stopOpacity="0.88" />
            <stop offset="55%" stopColor="#f59e0b" />
            <stop offset="100%" stopColor="#fde047" />
          </linearGradient>

          <linearGradient id={coreGradId} x1="50%" y1="100%" x2="50%" y2="0%">
            <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.95" />
            <stop offset="55%" stopColor="#e0f2fe" />
            <stop offset="100%" stopColor="#fef9c3" />
          </linearGradient>

          <linearGradient id={stoveTopGradId} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="#1e293b" />
            <stop offset="100%" stopColor="#0b1220" />
          </linearGradient>

          <linearGradient id={burnerGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#334155" />
            <stop offset="50%" stopColor="#64748b" />
            <stop offset="100%" stopColor="#334155" />
          </linearGradient>
        </defs>

        {/* Subtle rising sparks */}
        <circle
          cx="92"
          cy="34"
          r="1.8"
          fill="#fbbf24"
          style={{ animation: `gasSparkRise-${uid} 2.4s ease-out infinite` }}
        />
        <circle
          cx="62"
          cy="48"
          r="1.4"
          fill="#38bdf8"
          style={{ animation: `gasSparkRise-${uid} 2.9s ease-out 0.8s infinite` }}
        />
        <circle
          cx="188"
          cy="42"
          r="1.6"
          fill="#fb923c"
          style={{ animation: `gasSparkRise-${uid} 2.2s ease-out 1.3s infinite` }}
        />

        {/* Gas stove top & drip basin */}
        <path
          d="M58 144 L222 144 L246 172 L34 172 Z"
          fill={`url(#${stoveTopGradId})`}
          stroke="#64748b"
          strokeOpacity="0.7"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />

        {/* Recessed circular burner pan */}
        <ellipse
          cx="140"
          cy="158"
          rx="58"
          ry="11"
          fill="#060b14"
          stroke="#475569"
          strokeOpacity="0.6"
          strokeWidth="1"
        />

        {/* Burner base ring & crown */}
        <ellipse
          cx="140"
          cy="154"
          rx="34"
          ry="7.2"
          fill={`url(#${burnerGradId})`}
          stroke="#94a3b8"
          strokeOpacity="0.75"
          strokeWidth="1.2"
        />
        <ellipse
          cx="140"
          cy="148.5"
          rx="25"
          ry="5.4"
          fill="#475569"
          stroke="#cbd5e1"
          strokeOpacity="0.85"
          strokeWidth="1.2"
        />

        {/* Left & Right Trivet Brackets */}
        <g stroke="#94a3b8" strokeOpacity="0.7" strokeWidth="1.1" strokeLinejoin="round">
          <path d="M68 164 L85 142 L106 142 L103 147 L89 147 L77 164 Z" fill="#475569" />
          <path d="M212 164 L195 142 L174 142 L177 147 L191 147 L203 164 Z" fill="#475569" />
        </g>

        {/* Stove Front Control Panel */}
        <rect
          x="34"
          y="171"
          width="212"
          height="28"
          rx="8"
          fill="#172030"
          stroke="#64748b"
          strokeOpacity="0.75"
          strokeWidth="1.5"
        />
        <circle cx="62" cy="185" r="4" fill="#b91c1c" />
        <circle cx="62" cy="185" r="2.2" fill="#ef4444" opacity="0.9" />
        <text
          x="74"
          y="189.5"
          fill="#e2e8f0"
          fontSize="11.5"
          fontWeight="700"
          letterSpacing="0.8"
          style={{ fontFamily: 'Inter, system-ui, sans-serif' }}
        >
          開火中
        </text>

        {/* Rotary Knob with Amber Active Indicator */}
        <circle cx="212" cy="185" r="9.5" fill="#0f172a" stroke="#94a3b8" strokeWidth="1.5" />
        <circle cx="212" cy="185" r="6" fill="#1e293b" />
        <line
          x1="212"
          y1="185"
          x2="217"
          y2="179"
          stroke="#fbbf24"
          strokeWidth="2.3"
          strokeLinecap="round"
        />

        {/* Ring of 7 Animated Blue/Amber Gas Flame Jets */}
        {FLAME_JETS.map((jet) => (
          <g
            key={jet.id}
            transform={`translate(${jet.x}, ${jet.y}) rotate(${jet.tiltDeg}) scale(${jet.scaleX}, ${jet.scaleY})`}
            opacity={jet.opacity ?? 1}
          >
            <g
              style={{
                transformOrigin: '0px 0px',
                animation: `gasJetFlicker-${uid} ${jet.durationSec}s ease-in-out ${jet.delaySec}s infinite alternate`,
              }}
            >
              {/* Main cobalt-sky blue gas flame petal */}
              <path
                d="M0 -68 C10 -46, 17 -24, 13 -8 C10 0, 5 3, 0 3 C-5 3, -10 0, -13 -8 C-17 -24, -10 -46, 0 -68 Z"
                fill={`url(#${blueGradId})`}
              />
              {/* Warm amber-orange upper flame tip */}
              <path
                d="M0 -72 C6.5 -53, 9 -39, 6 -27 C3 -31, -3 -31, -6 -27 C-9 -39, -6.5 -53, 0 -72 Z"
                fill={`url(#${tipGradId})`}
              />
              {/* Bright pale-cream / ice-blue lower inner core */}
              <path
                d="M0 -34 C5.5 -22, 8.5 -12, 6.2 -3.5 C4.5 0, 2 1.2, 0 1.2 C-2 1.2, -4.5 0, -6.2 -3.5 C-8.5 -12, -5.5 -22, 0 -34 Z"
                fill={`url(#${coreGradId})`}
                opacity="0.95"
              />
            </g>
          </g>
        ))}
      </svg>
    </div>
  );
};

export default GasStoveFlame;
