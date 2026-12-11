import React from 'react';
import { motion } from 'motion/react';
import { INFRA_LOGO_SRC } from './InfraLogo';

interface SplashScreenProps {
  message?: string;
}

export const SplashScreen: React.FC<SplashScreenProps> = () => {
  return (
    <div
      className="fixed inset-0 z-[100] bg-black flex items-center justify-center p-6 select-none overflow-hidden"
      role="status"
      aria-live="polite"
      aria-label="Loading"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' }}
        className="relative flex items-center justify-center w-36 h-36 sm:w-40 sm:h-40"
      >
        {/* Outer subtle expanding circular fade */}
        <motion.div
          aria-hidden="true"
          className="absolute inset-0 rounded-full border border-white/25"
          animate={{ scale: [0.92, 1.24], opacity: [0.5, 0] }}
          transition={{ duration: 2.1, repeat: Infinity, ease: 'easeOut' }}
        />

        {/* Rotating circular sweep ring */}
        <motion.div
          aria-hidden="true"
          className="absolute inset-2 rounded-full border-2 border-transparent border-t-white/70 border-r-white/25"
          animate={{ rotate: 360 }}
          transition={{ duration: 1.6, repeat: Infinity, ease: 'linear' }}
        />

        {/* Circular app logo with gentle opacity fade */}
        <motion.div
          animate={{ opacity: [0.78, 1, 0.78], scale: [0.97, 1, 0.97] }}
          transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
          className="relative w-24 h-24 sm:w-28 sm:h-28 rounded-full bg-black border border-white/15 overflow-hidden flex items-center justify-center shadow-2xl"
        >
          <img
            src={INFRA_LOGO_SRC}
            alt="INFRA"
            referrerPolicy="no-referrer"
            draggable={false}
            className="w-full h-full object-contain p-[12%]"
          />
        </motion.div>
      </motion.div>
    </div>
  );
};

export default SplashScreen;
