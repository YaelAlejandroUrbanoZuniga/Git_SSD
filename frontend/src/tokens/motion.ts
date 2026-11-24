/**
 * ============================================================================
 * MOTION — Nexteer UI Kit v7
 * ============================================================================
 * Three durations, two curves, a closed set of animation classes. Every
 * @keyframes lives in styles/global.css and is switched off under
 * `prefers-reduced-motion` there. No component declares its own <style> block
 * with keyframes.
 * ============================================================================
 */

export const duration = {
  /** Hover background, color change, icon swap. */
  fast: 120,
  /** Hover shadow — the one exception: a shadow at 120ms reads as a jump. */
  shadow: 150,
  /** Modal/toast/veil in-out, page fade. */
  medium: 200,
  /** Sidebar collapse/expand and the <main> shift that follows it. */
  slow: 300,
} as const;

export const easing = {
  enter: 'ease-out',
  exit: 'ease-in',
  /** Only for infinite loops: LoadingState spin. */
  loop: 'linear',
} as const;

/** Ready-made transitions for `style`. */
export const transitions = {
  background: `background-color ${duration.fast}ms ${easing.enter}`,
  color: `color ${duration.fast}ms ${easing.enter}`,
  backgroundAndColor: `background-color ${duration.fast}ms ${easing.enter}, color ${duration.fast}ms ${easing.enter}`,
  shadow: `box-shadow ${duration.shadow}ms ${easing.enter}`,
  sidebar: `width ${duration.slow}ms ${easing.enter}`,
  mainShift: `margin-left ${duration.slow}ms ${easing.enter}`,
} as const;

/** How long a closing modal/toast stays mounted. MUST match `.is-closing` in global.css. */
export const EXIT_MS = duration.medium;
