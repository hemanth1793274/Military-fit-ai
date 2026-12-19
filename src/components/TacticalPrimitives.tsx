import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import type { PlatoonName } from '../types/domain';
import type { OverviewPlatoonScope, PlatoonRadarNode } from '../utils/tacticalMetrics';

interface AnimatedCounterProps {
  value: number;
  decimals?: number;
  suffix?: string;
  className?: string;
}

/**
 * Smoothly interpolates numeric KPI values using requestAnimationFrame and tabular figures.
 * Immediately snaps when prefers-reduced-motion is enabled.
 */
export function AnimatedCounter({
  value,
  decimals = 0,
  suffix = '',
  className = '',
}: AnimatedCounterProps) {
  const [display, setDisplay] = useState<number>(value);
  const prevRef = useRef<number>(value);

  useEffect(() => {
    const start = prevRef.current;
    const end = value;
    prevRef.current = end;

    if (
      Math.abs(end - start) < 0.001 ||
      (typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    ) {
      setDisplay(end);
      return;
    }

    let rafId = 0;
    const durationMs = 420;
    const t0 = performance.now();

    const step = (now: number) => {
      const progress = Math.min(1, (now - t0) / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(start + (end - start) * eased);
      if (progress < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        setDisplay(end);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [value]);

  return (
    <span className={`font-mono tabular-nums ${className}`}>
      {display.toFixed(decimals)}
      {suffix}
    </span>
  );
}

interface TacticalCardProps {
  children: ReactNode;
  className?: string;
  delay?: number;
  interactive?: boolean;
  onClick?: () => void;
  ariaLabel?: string;
  testId?: string;
}

/**
 * Single-elevation military tactical panel with hairline corner reticles and
 * smooth compositor-only entrance & hover elevation.
 */
export function TacticalCard({
  children,
  className = '',
  delay = 0,
  interactive = false,
  onClick,
  ariaLabel,
  testId,
}: TacticalCardProps) {
  const sharedProps = {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: {
      duration: 0.24,
      delay,
      ease: [0.16, 1, 0.3, 1] as const,
    },
    whileHover: interactive ? { y: -2 } : undefined,
    whileTap: interactive ? { scale: 0.99 } : undefined,
    'data-testid': testId,
  };

  if (onClick) {
    return (
      <motion.button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        {...sharedProps}
        className={`tactical-card tactical-reticle w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1F4E3D] focus-visible:ring-offset-2 ${className}`}
      >
        {children}
      </motion.button>
    );
  }

  return (
    <motion.div
      {...sharedProps}
      className={`tactical-card tactical-reticle ${className}`}
    >
      {children}
    </motion.div>
  );
}

interface TacticalRadarProps {
  nodes: PlatoonRadarNode[];
  selectedScope: OverviewPlatoonScope;
  onSelectPlatoon: (scope: OverviewPlatoonScope) => void;
}

const PLATOON_NODE_COLOR: Record<PlatoonName, string> = {
  Alpha: '#34D399',
  Bravo: '#38BDF8',
  Charlie: '#F59E0B',
};

/**
 * Interactive SVG Military Readiness Plot with clickable platoon nodes.
 */
export function TacticalRadar({
  nodes,
  selectedScope,
  onSelectPlatoon,
}: TacticalRadarProps) {
  return (
    <div
      className="relative flex h-36 w-36 shrink-0 items-center justify-center sm:h-40 sm:w-40"
      data-testid="tactical-readiness-radar"
    >
      <svg
        viewBox="0 0 160 160"
        className="h-full w-full overflow-visible"
        role="img"
        aria-label="Interactive platoon readiness radar"
      >
        <defs>
          <radialGradient id="radar-bg" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#1F4E3D" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#0C130F" stopOpacity="0.92" />
          </radialGradient>
        </defs>

        {/* Outer bezel & concentric range rings */}
        <circle cx="80" cy="80" r="68" fill="url(#radar-bg)" stroke="#2F4639" strokeWidth="1.25" />
        <circle cx="80" cy="80" r="48" fill="none" stroke="#2A3F33" strokeWidth="0.9" strokeDasharray="3 3" />
        <circle cx="80" cy="80" r="28" fill="none" stroke="#24382D" strokeWidth="0.9" />

        {/* Crosshair axes */}
        <line x1="80" y1="12" x2="80" y2="148" stroke="#24382D" strokeWidth="0.9" />
        <line x1="12" y1="80" x2="148" y2="80" stroke="#24382D" strokeWidth="0.9" />

        {/* Interactive Platoon Nodes */}
        {nodes.map((node) => {
          const isSelected = selectedScope === node.platoon;
          const color = PLATOON_NODE_COLOR[node.platoon];
          return (
            <g
              key={node.platoon}
              onClick={() =>
                onSelectPlatoon(selectedScope === node.platoon ? 'All' : node.platoon)
              }
              className="cursor-pointer"
              role="button"
              tabIndex={0}
              aria-label={`Filter overview to ${node.platoon} Platoon (${node.avgReadiness.toFixed(1)} readiness)`}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectPlatoon(selectedScope === node.platoon ? 'All' : node.platoon);
                }
              }}
            >
              {isSelected && (
                <circle
                  cx={node.x}
                  cy={node.y}
                  r="11"
                  fill="none"
                  stroke={color}
                  strokeWidth="1.5"
                  strokeOpacity="0.8"
                />
              )}
              <circle
                cx={node.x}
                cy={node.y}
                r={isSelected ? '6.5' : '5'}
                fill={color}
                stroke="#0F1713"
                strokeWidth="1.5"
              />
              <text
                x={node.x}
                y={node.y - 10}
                textAnchor="middle"
                fill="#E2E8F0"
                fontSize="8.5"
                fontFamily="IBM Plex Mono, monospace"
                fontWeight="600"
              >
                {node.platoon[0]}·{Math.round(node.avgReadiness)}
              </text>
            </g>
          );
        })}

        {/* Center hub */}
        <circle cx="80" cy="80" r="3" fill="#B47B2B" />
      </svg>
    </div>
  );
}
