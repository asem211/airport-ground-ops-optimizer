import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

export interface TutorialStep {
  id: string;
  targetSelector: string;
  title: string;
  body: string;
  actionHint: string;
  placement?: 'top' | 'bottom' | 'left' | 'right';
}

interface TutorialOverlayProps {
  open: boolean;
  steps: TutorialStep[];
  stepIndex: number;
  onStepChange: (nextIndex: number) => void;
  onClose: (completed: boolean) => void;
}

interface TargetRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const CARD_W = 340;
const CARD_EST_H = 196;

export const TutorialOverlay: React.FC<TutorialOverlayProps> = ({
  open,
  steps,
  stepIndex,
  onStepChange,
  onClose,
}) => {
  const [rect, setRect] = useState<TargetRect | null>(null);
  const [vp, setVp] = useState<{ w: number; h: number }>({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  });

  const activeStep = steps[stepIndex];

  const findVisibleTarget = useCallback((selector: string): HTMLElement | null => {
    const candidates = Array.from(document.querySelectorAll(selector)) as HTMLElement[];
    return (
      candidates.find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) ?? candidates[0] ?? null
    );
  }, []);

  const measureTarget = useCallback(() => {
    if (!open || !activeStep) {
      setRect(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    setVp({ w: vw, h: vh });

    const el = findVisibleTarget(activeStep.targetSelector);
    if (!el) {
      setRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    setRect({
      top: Math.max(4, r.top - PAD),
      left: Math.max(4, r.left - PAD),
      width: Math.min(vw - 8, r.width + PAD * 2),
      height: Math.min(vh - 8, r.height + PAD * 2),
    });
  }, [open, activeStep, findVisibleTarget]);

  // Scroll active target into view cleanly and re-measure
  useLayoutEffect(() => {
    if (!open || !activeStep) return;
    const el = findVisibleTarget(activeStep.targetSelector);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
    const t1 = window.setTimeout(measureTarget, 80);
    const t2 = window.setTimeout(measureTarget, 320);
    measureTarget();
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [open, activeStep, findVisibleTarget, measureTarget]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => measureTarget();
    const onScroll = () => measureTarget();
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, measureTarget]);

  // Keyboard navigation: Left/Right arrows + Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose(false);
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        if (stepIndex < steps.length - 1) onStepChange(stepIndex + 1);
        else onClose(true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (stepIndex > 0) onStepChange(stepIndex - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, stepIndex, steps.length, onStepChange, onClose]);

  if (!open || !activeStep) return null;

  const isFirst = stepIndex === 0;
  const isLast = stepIndex === steps.length - 1;
  const cardWidth = Math.min(CARD_W, vp.w - 24);

  // Compute popover position anchored cleanly near spotlight rect, clamped inside viewport
  let cardTop = Math.max(16, vp.h / 2 - CARD_EST_H / 2);
  let cardLeft = Math.max(12, vp.w / 2 - cardWidth / 2);

  if (rect) {
    const spaceBelow = vp.h - (rect.top + rect.height);
    const spaceAbove = rect.top;
    const spaceRight = vp.w - (rect.left + rect.width);
    const spaceLeft = rect.left;
    const pref = activeStep.placement;

    if ((pref === 'left' || !pref) && spaceLeft >= cardWidth + 24 && rect.width < vp.w * 0.55) {
      cardLeft = rect.left - cardWidth - 14;
      cardTop = Math.max(16, Math.min(vp.h - CARD_EST_H - 16, rect.top));
    } else if (pref === 'right' && spaceRight >= cardWidth + 24) {
      cardLeft = rect.left + rect.width + 14;
      cardTop = Math.max(16, Math.min(vp.h - CARD_EST_H - 16, rect.top));
    } else if (pref === 'top' && spaceAbove >= CARD_EST_H + 20) {
      cardTop = rect.top - CARD_EST_H - 14;
      cardLeft = Math.max(12, Math.min(vp.w - cardWidth - 12, rect.left + rect.width / 2 - cardWidth / 2));
    } else if (spaceBelow >= CARD_EST_H + 20) {
      cardTop = rect.top + rect.height + 14;
      cardLeft = Math.max(12, Math.min(vp.w - cardWidth - 12, rect.left + rect.width / 2 - cardWidth / 2));
    } else if (spaceAbove >= CARD_EST_H + 20) {
      cardTop = rect.top - CARD_EST_H - 14;
      cardLeft = Math.max(12, Math.min(vp.w - cardWidth - 12, rect.left + rect.width / 2 - cardWidth / 2));
    } else {
      cardTop = Math.max(16, vp.h - CARD_EST_H - 20);
      cardLeft = Math.max(12, vp.w / 2 - cardWidth / 2);
    }
  }

  const maskId = 'aeroturn-tour-cutout';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Tutorial step ${stepIndex + 1} of ${steps.length}: ${activeStep.title}`}
      data-testid="tutorial-overlay"
      className="fixed inset-0 z-[1400] pointer-events-auto"
    >
      {/* Full-screen dark scrim with crisp SVG spotlight cutout */}
      <svg
        className="fixed inset-0 w-full h-full pointer-events-auto"
        onClick={() => onClose(false)}
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {rect && (
              <rect
                x={rect.left}
                y={rect.top}
                width={Math.max(0, rect.width)}
                height={Math.max(0, rect.height)}
                rx="6"
                ry="6"
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill="rgba(7, 9, 13, 0.72)"
          mask={`url(#${maskId})`}
        />
      </svg>

      {/* Crisp spotlight border around active target */}
      {rect && (
        <div
          aria-hidden="true"
          className="fixed rounded-[6px] border-2 border-[#38BDF8] pointer-events-none transition-transform duration-150"
          style={{
            top: rect.top,
            left: rect.left,
            width: Math.max(0, rect.width),
            height: Math.max(0, rect.height),
          }}
        />
      )}

      {/* Nocturnal Tower Guided Callout Card */}
      <div
        data-testid="tutorial-card"
        style={{ top: cardTop, left: cardLeft, width: cardWidth }}
        className="fixed border border-[#38BDF8]/60 bg-[#161920] rounded p-4 space-y-3 text-[#F3F4F6]"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
              Step {stepIndex + 1} of {steps.length}
            </div>
            <h2 className="text-sm font-semibold text-[#F3F4F6] leading-snug">
              {activeStep.title}
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close tutorial"
            onClick={() => onClose(false)}
            className="p-1 rounded text-[#9CA3AF] hover:text-white hover:bg-[#1E232D] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[#CBD5E1]">{activeStep.body}</p>

        <div className="text-[11px] font-mono text-[#94A3B8] border-t border-[#262B36] pt-2">
          {activeStep.actionHint}
        </div>

        {/* Step progress strip */}
        <div className="flex items-center gap-1" aria-hidden="true">
          {steps.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              tabIndex={-1}
              onClick={() => onStepChange(idx)}
              className={`h-1 flex-1 rounded-sm transition-colors ${
                idx === stepIndex
                  ? 'bg-[#38BDF8]'
                  : idx < stepIndex
                  ? 'bg-[#10B981]/70'
                  : 'bg-[#262B36]'
              }`}
            />
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            type="button"
            onClick={() => onClose(false)}
            className="text-xs text-[#9CA3AF] hover:text-white transition-colors whitespace-nowrap"
          >
            Skip tour
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onStepChange(Math.max(0, stepIndex - 1))}
              disabled={isFirst}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded border border-[#262B36] bg-[#0F1115] text-[#D1D5DB] hover:bg-[#1E232D] disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> Back
            </button>
            <button
              type="button"
              onClick={() => {
                if (isLast) onClose(true);
                else onStepChange(stepIndex + 1);
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors whitespace-nowrap"
            >
              <span>{isLast ? 'Finish' : 'Next'}</span>
              {!isLast && <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
