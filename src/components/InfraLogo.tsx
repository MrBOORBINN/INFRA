import React from 'react';
import { motion } from 'motion/react';
import { cn } from '../lib/utils';

interface InfraLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  animated?: boolean;
  showWordmark?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: { box: 'w-6 h-6 rounded-full', text: 'text-xs' },
  sm: { box: 'w-8 h-8 rounded-full', text: 'text-sm' },
  md: { box: 'w-10 h-10 rounded-full', text: 'text-base' },
  lg: { box: 'w-16 h-16 rounded-full', text: 'text-2xl' },
  xl: { box: 'w-20 h-20 rounded-full', text: 'text-3xl' },
};

export const INFRA_LOGO_SRC = '/assets/aistudio/INFRA_icon_black_white_512_040563a8.png';

export const InfraLogo: React.FC<InfraLogoProps> = ({
  size = 'md',
  animated = false,
  showWordmark = false,
  className,
}) => {
  const dims = SIZE_MAP[size];

  return (
    <div className={cn('inline-flex items-center gap-2.5 select-none', className)}>
      <div
        className={cn(
          'relative flex items-center justify-center bg-black border border-white/15 shrink-0 overflow-hidden shadow-lg',
          dims.box
        )}
      >
        {animated && (
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/25"
            animate={{ opacity: [0.35, 0.9, 0.35] }}
            transition={{ duration: 2.4, repeat: Infinity, ease: 'easeInOut' }}
          />
        )}
        <img
          src={INFRA_LOGO_SRC}
          alt="INFRA Logo"
          referrerPolicy="no-referrer"
          draggable={false}
          className="w-full h-full object-contain p-[10%]"
        />
      </div>
      {showWordmark && (
        <span className={cn('font-black tracking-tight text-white', dims.text)}>
          INFRA
        </span>
      )}
    </div>
  );
};

export default InfraLogo;
