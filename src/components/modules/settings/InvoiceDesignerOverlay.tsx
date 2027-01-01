import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { InvoiceDesignerElement } from '../../../utils/dualInvoicePrint';

export interface DesignerElementPatch {
  seq: number;
  id: string;
  patch: Partial<InvoiceDesignerElement>;
}

interface Box {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Drag {
  box: Box;
  mode: 'move' | 'resize';
  startX: number;
  startY: number;
  dx: number;
  dy: number;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(n)));

/**
 * Mouse move/resize handles for the custom designer elements, drawn above the preview iframe.
 * The iframe runs no scripts; we only read element positions from its document.
 */
export const InvoiceDesignerOverlay: React.FC<{
  frame: HTMLIFrameElement | null;
  html: string;
  elements: InvoiceDesignerElement[];
  onPatch: (id: string, patch: Partial<InvoiceDesignerElement>) => void;
}> = ({ frame, html, elements, onPatch }) => {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);

  const measure = useCallback(() => {
    const doc = frame?.contentDocument;
    if (!frame || !doc) return setBoxes([]);
    const next: Box[] = [];
    doc.querySelectorAll<HTMLElement>('[data-designer-id]').forEach((node) => {
      const r = node.getBoundingClientRect();
      next.push({
        id: String(node.dataset.designerId),
        left: frame.offsetLeft + frame.clientLeft + r.left,
        top: frame.offsetTop + frame.clientTop + r.top,
        width: r.width,
        height: Math.max(r.height, 6),
      });
    });
    setBoxes(next);
  }, [frame]);

  useEffect(() => {
    if (!frame) return;
    measure();
    frame.addEventListener('load', measure);
    const doc = frame.contentDocument;
    doc?.addEventListener('scroll', measure, true);
    const timer = window.setTimeout(measure, 150);
    return () => {
      window.clearTimeout(timer);
      frame.removeEventListener('load', measure);
      doc?.removeEventListener('scroll', measure, true);
    };
  }, [frame, html, measure]);

  const start = (event: React.PointerEvent, box: Box, mode: Drag['mode']) => {
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    dragRef.current = { box, mode, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0 };
    setDrag(dragRef.current);
  };

  const move = (event: React.PointerEvent) => {
    const cur = dragRef.current;
    if (!cur) return;
    dragRef.current = { ...cur, dx: event.clientX - cur.startX, dy: event.clientY - cur.startY };
    setDrag(dragRef.current);
  };

  const end = () => {
    const cur = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!cur || (!cur.dx && !cur.dy)) return;
    const el = elements.find((item) => item.id === cur.box.id);
    if (!el) return;
    if (cur.mode === 'move') {
      onPatch(el.id, {
        offsetXPx: clamp(Number(el.offsetXPx || 0) + cur.dx, -120, 120),
        offsetYPx: clamp(Number(el.offsetYPx || 0) + cur.dy, -80, 80),
      });
      return;
    }
    // widthPct is relative to the element's container, so scale it by the pixel ratio.
    const oldPct = Number(el.widthPct || 100);
    const ratio = (cur.box.width + cur.dx) / Math.max(1, cur.box.width);
    const baseHeight = Number(el.heightPx || cur.box.height);
    onPatch(el.id, {
      widthPct: clamp(oldPct * ratio, 10, 100),
      heightPx: el.type === 'divider'
        ? clamp(baseHeight + cur.dy / 4, 1, 8)
        : clamp(baseHeight + cur.dy, 18, 200),
    });
  };

  return (
    <>
      {boxes.map((box) => {
        const active = drag?.box.id === box.id ? drag : null;
        return (
          <div
            key={box.id}
            data-testid={`designer-handle-${box.id}`}
            onPointerDown={(e) => start(e, box, 'move')}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
            className="absolute border border-dashed border-blue-600 hover:bg-blue-500/10 cursor-move touch-none"
            style={{
              left: box.left + (active?.mode === 'move' ? active.dx : 0),
              top: box.top + (active?.mode === 'move' ? active.dy : 0),
              width: Math.max(12, box.width + (active?.mode === 'resize' ? active.dx : 0)),
              height: Math.max(6, box.height + (active?.mode === 'resize' ? active.dy : 0)),
            }}
          >
            <span
              onPointerDown={(e) => start(e, box, 'resize')}
              onPointerMove={move}
              onPointerUp={end}
              onPointerCancel={end}
              className="absolute -bottom-1.5 -right-1.5 w-3 h-3 rounded-sm bg-blue-600 cursor-nwse-resize touch-none"
            />
          </div>
        );
      })}
    </>
  );
};
