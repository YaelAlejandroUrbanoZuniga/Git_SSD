import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useHover } from '../hooks/useHover';
import { actionIcons } from '../tokens/icons';
import { colors } from '../tokens/colors';
import { type as textType } from '../tokens/typography';
import { padding, radius, shadows, widths } from '../tokens/spacing';

interface InfoHintProps {
  /** Full methodology text. Multiple strings render as separate paragraphs. */
  text: string | string[];
  /** Which edge of the trigger the popover hangs from. */
  align?: 'left' | 'right';
  /** Accessible name for the trigger button (read by screen readers). */
  label?: string;
}

/**
 * Small "i" trigger that opens a popover with a chart/card's full methodology —
 * the long-form explanation a card's one-line subtitle has no room for. Opens
 * on click or hover, closes on outside click or Escape (never on mouse leave,
 * so moving the pointer from the icon into the popover never dismisses it).
 * Keyboard users can reach it by Tab (focus opens it too) and dismiss it with
 * Escape or by tabbing away.
 */
export function InfoHint({ text, align = 'left', label = 'More information' }: InfoHintProps) {
  const [open, setOpen] = useState(false);
  const [hovered, hoverProps] = useHover();
  const rootRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Escape re-focuses the trigger (so keyboard users don't lose their place),
  // and that focus would otherwise immediately reopen the popover via
  // `onFocus` below — this flag tells the next `onFocus` to skip that.
  const suppressNextFocusOpen = useRef(false);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      suppressNextFocusOpen.current = true;
      buttonRef.current?.focus();
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const lines = Array.isArray(text) ? text : [text];
  const popoverStyle: CSSProperties = {
    position: 'absolute', top: 'calc(100% + 6px)', [align]: 0, zIndex: 30,
    width: widths.tooltip, maxWidth: '80vw', maxHeight: widths.tooltipMaxHeight, overflowY: 'auto',
    backgroundColor: colors.core.surface, border: `1px solid ${colors.neutral.borderSoft}`,
    borderRadius: radius.tooltip, boxShadow: shadows.dropdown, padding: padding.tooltip,
  };

  return (
    <span ref={rootRef} style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-label={label}
        title={label}
        // A real click first fires a mouseenter (the pointer has to arrive before it can
        // press), which already opens the popover below — a click handler that *toggled*
        // would then immediately close what hover just opened. Click only ever opens it;
        // closing is outside-click/Escape/blur only, per this component's contract.
        onClick={() => setOpen(true)}
        onMouseEnter={() => { hoverProps.onMouseEnter(); setOpen(true); }}
        onMouseLeave={hoverProps.onMouseLeave}
        onFocus={() => {
          if (suppressNextFocusOpen.current) { suppressNextFocusOpen.current = false; return; }
          setOpen(true);
        }}
        onBlur={e => { if (!rootRef.current?.contains(e.relatedTarget as Node)) setOpen(false); }}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 16, height: 16, padding: 0, border: 'none', background: 'none',
          cursor: 'pointer', color: hovered || open ? colors.semantic.link : colors.core.structure,
        }}
      >
        <FontAwesomeIcon icon={actionIcons.info} style={{ fontSize: 12 }} />
      </button>
      {open && (
        <div role="tooltip" style={popoverStyle}>
          {lines.map((line, i) => (
            <p key={i} style={{ ...textType.bodySecondary, fontSize: 12, margin: i === 0 ? 0 : '6px 0 0' }}>
              {line}
            </p>
          ))}
        </div>
      )}
    </span>
  );
}
