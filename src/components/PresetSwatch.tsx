import React from 'react';
import { SquishyPreset } from '../types/squishy';

interface PresetSwatchProps {
  preset: SquishyPreset;
}

export const PresetSwatch: React.FC<PresetSwatchProps> = ({ preset }) => {
  const { shell, core, shape } = preset;

  return (
    <div
      className="relative w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border border-black/10 shadow-sm overflow-hidden"
      style={{
        background: `linear-gradient(135deg, ${preset.matTheme.bgFrom}, ${preset.matTheme.bgTo})`,
      }}
    >
      {/* Core preview circle */}
      <div
        className="w-6 h-6 rounded-full shadow-inner flex items-center justify-center"
        style={{
          background: `radial-gradient(circle at 30% 30%, ${core.subsurfaceColor}, ${core.primaryColor}, ${core.secondaryColor})`,
        }}
      >
        {/* Crispy shell cap with crack line */}
        <div
          className="w-6 h-6 rounded-full relative overflow-hidden border border-white/40"
          style={{
            background: `linear-gradient(145deg, ${shell.highlightColor}, ${shell.baseColor})`,
            opacity: Math.max(0.55, shell.opacity),
            clipPath:
              shape === 'star-orb'
                ? 'polygon(50% 4%, 64% 35%, 98% 38%, 72% 60%, 81% 95%, 50% 76%, 19% 95%, 28% 60%, 2% 38%, 36% 35%)'
                : undefined,
          }}
        >
          <svg viewBox="0 0 28 28" className="w-full h-full">
            <path
              d="M5 10 L13 13 L11 21 M13 13 L22 9"
              fill="none"
              stroke={shell.crackLineColor}
              strokeWidth="1.4"
              strokeLinecap="round"
              opacity="0.85"
            />
          </svg>
        </div>
      </div>
    </div>
  );
};
