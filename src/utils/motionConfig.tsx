import { motion } from 'motion/react';

/**
 * MORPHO KINETIC PHYSICS TOKENS
 * Calibrated after Apple HIG & Linear tactile spring grammar:
 * - Zero sluggish float, zero jarring bounce.
 * - Snappy, damped, hardware-accelerated transforms only.
 */
export const SPRING_TACTILE = {
  type: 'spring' as const,
  stiffness: 520,
  damping: 34,
  mass: 0.72,
};

export const SPRING_FLUID = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 30,
  mass: 0.85,
};

export const SPRING_POP = {
  type: 'spring' as const,
  stiffness: 460,
  damping: 22,
  mass: 0.7,
};

export const EASE_EXPO_OUT = [0.22, 1, 0.36, 1] as const;

/**
 * Signature Micro-Celebration SVG Checkmark:
 * Crisp circular stamp + smooth pathLength stroke draw on completion.
 */
export function AnimatedCheckmark({
  size = 18,
  className = '',
}: {
  size?: number;
  className?: string;
}) {
  return (
    <motion.svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      initial={{ scale: 0.72, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={SPRING_POP}
      aria-hidden="true"
    >
      <motion.circle
        cx="12"
        cy="12"
        r="10.5"
        fill="currentColor"
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.18, ease: EASE_EXPO_OUT }}
      />
      <motion.path
        d="M7.6 12.3L10.7 15.3L16.7 9.2"
        stroke="#ffffff"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0, opacity: 0 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.28, delay: 0.06, ease: EASE_EXPO_OUT }}
      />
    </motion.svg>
  );
}

/**
 * Animated SVG Flow Connector for the Visual Pipeline Studio.
 * - Idle: serene subtle architectural hairline with crisp arrowhead.
 * - Active: Cobalt optical beam gliding along the track (`morpho-flow-beam`).
 * - Done: Emerald confirmation stroke.
 */
export function StepConnectorBeam({
  active = false,
  done = false,
  vertical = false,
}: {
  active?: boolean;
  done?: boolean;
  vertical?: boolean;
}) {
  if (vertical) {
    return (
      <div className="flex h-7 w-full items-center justify-center" aria-hidden="true">
        <svg width="24" height="28" viewBox="0 0 24 28" fill="none" className="overflow-visible">
          <path
            d="M12 0 L12 22"
            stroke="var(--border-strong)"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          {active && (
            <path
              d="M12 0 L12 22"
              stroke="var(--accent)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeDasharray="6 6"
              className="morpho-flow-beam"
            />
          )}
          {done && !active && (
            <motion.path
              d="M12 0 L12 22"
              stroke="var(--success)"
              strokeWidth="2"
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.28, ease: EASE_EXPO_OUT }}
            />
          )}
          <path
            d="M8.5 18.5 L12 22.5 L15.5 18.5"
            stroke={active ? 'var(--accent)' : done ? 'var(--success)' : 'var(--ink-3)'}
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    );
  }

  return (
    <div className="flex w-7 shrink-0 items-center justify-center" aria-hidden="true">
      <svg width="28" height="22" viewBox="0 0 28 22" fill="none" className="overflow-visible">
        <path
          d="M2 11 C9 11, 15 11, 22 11"
          stroke="var(--border-strong)"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        {active && (
          <path
            d="M2 11 C9 11, 15 11, 22 11"
            stroke="var(--accent)"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeDasharray="6 6"
            className="morpho-flow-beam"
          />
        )}
        {done && !active && (
          <motion.path
            d="M2 11 C9 11, 15 11, 22 11"
            stroke="var(--success)"
            strokeWidth="2"
            strokeLinecap="round"
            initial={{ pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.3, ease: EASE_EXPO_OUT }}
          />
        )}
        <path
          d="M18.8 7.5 L23 11 L18.8 14.5"
          stroke={active ? 'var(--accent)' : done ? 'var(--success)' : 'var(--ink-3)'}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
