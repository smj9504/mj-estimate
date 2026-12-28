/**
 * Rubs unwanted marks out of a signature read from a photo: the line it was
 * signed on, the edge of a form, specks. One finger or the mouse erases;
 * "Bring back" paints the original ink in again where too much went. Zoomed in,
 * "Move" drags the view, and two fingers pinch and move it with any tool.
 *
 * What was done is kept as strokes over the ink as it was read, so undo is
 * dropping the last one, and opening it again picks up where it was left.
 */

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Modal, Segmented, Slider } from 'antd';
import { UndoOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import { useSheetModal } from '../common/ui';
import { signatureImage } from './signaturePhoto';
import './signatureEraser.css';

type Brush = 'erase' | 'restore';
type Tool = Brush | 'move';
interface Point { x: number; y: number }

export interface EraserStroke {
  tool: Brush;
  /** Width and points are in the source's pixels */
  width: number;
  points: Point[];
}

interface Props {
  open: boolean;
  title: string;
  /** The ink on clear paper, as read from the photo */
  source: HTMLCanvasElement;
  strokes: EraserStroke[];
  onClose: () => void;
  onDone: (image: string, strokes: EraserStroke[]) => void;
}

const MAX_ZOOM = 8;
const ZOOM_STEP = 1.5;
// Room around the ink, so a stroke can start outside it
const STAGE_MARGIN = 20;
// A second finger this soon after the first, or before it has gone this far on
// the screen, means a pinch, not a stroke
const PINCH_GRACE_MS = 250;
const PINCH_GRACE_PX = 10;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(1, zoom));

/** Paints a stroke, or the part of it from the given point on */
const paint = (canvas: HTMLCanvasElement, source: HTMLCanvasElement, stroke: EraserStroke, from = 0) => {
  const context = canvas.getContext('2d');
  const points = stroke.points.slice(from);
  if (!context || !points.length) return;
  context.save();
  context.lineWidth = stroke.width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  // A tap is a line to where it started, which the round cap makes a dot
  (points.length > 1 ? points.slice(1) : points).forEach(({ x, y }) => context.lineTo(x, y));
  context.globalCompositeOperation = 'destination-out';
  context.stroke();
  if (stroke.tool === 'restore') {
    // Clear what's there, then add the original: painting over would thicken soft edges
    const original = context.createPattern(source, 'no-repeat');
    if (original) {
      context.globalCompositeOperation = 'lighter';
      context.strokeStyle = original;
      context.stroke();
    }
  }
  context.restore();
};

/** The source with every stroke done to it */
const repaint = (canvas: HTMLCanvasElement, source: HTMLCanvasElement, strokes: EraserStroke[]) => {
  const context = canvas.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0);
  strokes.forEach(stroke => paint(canvas, source, stroke));
};

const SignatureEraser: React.FC<Props> = ({ open, title, source, strokes: startStrokes, onClose, onDone }) => {
  const { isPhone, sheetProps } = useSheetModal();
  const [strokes, setStrokes] = useState<EraserStroke[]>(startStrokes);
  const [tool, setTool] = useState<Tool>('erase');
  const [size, setSize] = useState(18);
  // An object, so moving two fingers without changing the zoom still places the view
  const [view, setView] = useState({ zoom: 1 });
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [blank, setBlank] = useState(false);

  // Set as they mount: the dialog puts its content in after the first render
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const ring = useRef<HTMLDivElement>(null);

  const fingers = useRef(new Map<number, Point>());
  const live = useRef<{ stroke: EraserStroke; startedAt: number } | null>(null);
  // Where the Move tool last was
  const dragged = useRef<Point | null>(null);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  // The spot on the ink (as a share of it) to hold at a place on the screen while zooming
  const anchor = useRef<{ share: Point; at: Point } | null>(null);

  const fit = room.width
    ? Math.min((room.width - STAGE_MARGIN * 2) / source.width, (room.height - STAGE_MARGIN * 2) / source.height)
    : 0;
  const scale = fit * view.zoom;

  // `startStrokes` only matters as it opens
  useEffect(() => {
    if (!open) return;
    setStrokes(startStrokes);
    setTool('erase');
    setView({ zoom: 1 });
    setBlank(false);
    fingers.current.clear();
    live.current = null;
    dragged.current = null;
    pinch.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!stage) return undefined;
    // The border box: a scrollbar showing up must not change the fit
    const measure = () => setRoom({ width: stage.offsetWidth, height: stage.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);

  useLayoutEffect(() => {
    if (canvas) repaint(canvas, source, strokes);
  }, [canvas, source, strokes]);

  // ── Zoom ──────────────────────────────────────────

  const holdAt = useCallback((at: Point) => {
    if (!canvas) return;
    const box = canvas.getBoundingClientRect();
    anchor.current = { share: { x: (at.x - box.left) / box.width, y: (at.y - box.top) / box.height }, at };
  }, [canvas]);

  useLayoutEffect(() => {
    if (!anchor.current || !canvas || !stage) return;
    const { share, at } = anchor.current;
    const box = canvas.getBoundingClientRect();
    stage.scrollLeft += box.left + share.x * box.width - at.x;
    stage.scrollTop += box.top + share.y * box.height - at.y;
    if (!pinch.current) anchor.current = null;
  }, [view, canvas, stage]);

  const zoomBy = (factor: number) => {
    if (!stage) return;
    const box = stage.getBoundingClientRect();
    holdAt({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    setView(({ zoom }) => ({ zoom: clampZoom(zoom * factor) }));
  };

  // A trackpad pinch, or Ctrl and the wheel. The plain wheel scrolls the view.
  useEffect(() => {
    if (!stage) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      holdAt({ x: event.clientX, y: event.clientY });
      setView(({ zoom }) => ({ zoom: clampZoom(zoom * Math.exp(-event.deltaY * 0.01)) }));
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [stage, holdAt]);

  // ── Strokes ───────────────────────────────────────

  const undo = useCallback(() => {
    if (live.current) return;
    setBlank(false);
    setStrokes(prev => prev.slice(0, -1));
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, undo]);

  const pointOnInk = (event: React.PointerEvent): Point => {
    const box = (canvas as HTMLCanvasElement).getBoundingClientRect();
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
  };

  const moveRing = (event: React.PointerEvent, shown = true) => {
    if (!ring.current || !stage) return;
    const box = stage.getBoundingClientRect();
    ring.current.style.transform = `translate(${event.clientX - box.left - size / 2}px, ${event.clientY - box.top - size / 2}px)`;
    ring.current.style.opacity = shown ? '1' : '0';
  };

  /** A stroke that has only just begun, by the finger that turns out to be half of a pinch */
  const barelyBegun = ({ stroke, startedAt }: { stroke: EraserStroke; startedAt: number }) => {
    const [first] = stroke.points;
    return performance.now() - startedAt < PINCH_GRACE_MS
      || stroke.points.every(({ x, y }) => Math.hypot(x - first.x, y - first.y) * scale < PINCH_GRACE_PX);
  };

  const finishStroke = () => {
    const done = live.current?.stroke;
    live.current = null;
    if (done) setStrokes(prev => [...prev, done]);
  };

  const twoFingers = () => {
    const [a, b] = Array.from(fingers.current.values());
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!stage || !canvas || !scale || event.button !== 0) return;
    // On a scrollbar
    const box = stage.getBoundingClientRect();
    if (event.clientX - box.left > stage.clientWidth || event.clientY - box.top > stage.clientHeight) return;

    stage.setPointerCapture(event.pointerId);
    fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (fingers.current.size === 2) {
      if (live.current && barelyBegun(live.current)) {
        live.current = null;
        repaint(canvas, source, strokes);
      } else {
        finishStroke();
      }
      dragged.current = null;
      const { distance, middle } = twoFingers();
      pinch.current = { distance, zoom: view.zoom };
      holdAt(middle);
      moveRing(event, false);
      return;
    }
    if (fingers.current.size > 1) return;

    if (tool === 'move') {
      dragged.current = { x: event.clientX, y: event.clientY };
      return;
    }
    setBlank(false);
    const stroke: EraserStroke = { tool, width: size / scale, points: [pointOnInk(event)] };
    live.current = { stroke, startedAt: performance.now() };
    paint(canvas, source, stroke);
    moveRing(event);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (fingers.current.has(event.pointerId)) {
      fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinch.current) {
      if (fingers.current.size < 2 || !anchor.current) return;
      const { distance, middle } = twoFingers();
      anchor.current.at = middle;
      setView({ zoom: clampZoom(pinch.current.zoom * (distance / pinch.current.distance)) });
      return;
    }
    if (dragged.current && stage) {
      stage.scrollLeft -= event.clientX - dragged.current.x;
      stage.scrollTop -= event.clientY - dragged.current.y;
      dragged.current = { x: event.clientX, y: event.clientY };
      return;
    }
    if (event.pointerType === 'mouse' || live.current) moveRing(event, tool !== 'move');
    if (!live.current || !canvas) return;
    const { stroke } = live.current;
    stroke.points.push(pointOnInk(event));
    paint(canvas, source, stroke, stroke.points.length - 2);
  };

  const onPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!fingers.current.delete(event.pointerId)) return;
    if (event.pointerType !== 'mouse') moveRing(event, false);
    if (pinch.current) {
      // The finger left behind doesn't start erasing
      if (fingers.current.size === 0) {
        pinch.current = null;
        anchor.current = null;
      }
      return;
    }
    dragged.current = null;
    finishStroke();
  };

  const done = () => {
    if (!canvas) return;
    const image = signatureImage(canvas);
    if (image) onDone(image, strokes);
    else setBlank(true);
  };

  const drawSource = useCallback((ghost: HTMLCanvasElement | null) => {
    ghost?.getContext('2d')?.drawImage(source, 0, 0);
  }, [source]);

  const shown = { width: source.width * scale, height: source.height * scale };

  return (
    <Modal
      {...sheetProps}
      open={open}
      title={title}
      width={720}
      // A stroke that runs off the dialog, or a stray tap, must not lose the work
      maskClosable={false}
      onCancel={onClose}
      footer={(
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="primary" onClick={done}>Done</Button>
        </>
      )}
    >
      <p className="sige-lead">
        Rub out anything that isn&apos;t the signature.{' '}
        {isPhone
          ? 'Pinch to zoom in. To get around, use Move or two fingers.'
          : 'Zoom in for fine work, and use Move to get around.'}
      </p>

      <div className="sige-frame">
        <div
          ref={setStage}
          className={`sige-stage${tool === 'move' ? ' is-move' : ''}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onPointerLeave={event => moveRing(event, false)}
        >
          <div className="sige-ink" style={shown}>
            {/* What was erased, faintly, to see what can come back */}
            {tool === 'restore' && (
              <canvas
                ref={drawSource}
                className="sige-ghost"
                width={source.width}
                height={source.height}
                aria-hidden
              />
            )}
            <canvas
              ref={setCanvas}
              width={source.width}
              height={source.height}
              role="img"
              aria-label="The signature from your picture"
            />
          </div>
        </div>
        <div ref={ring} className="sige-ring" style={{ width: size, height: size }} aria-hidden />
        <div className="sige-zoom">
          <Button
            type="text"
            icon={<ZoomOutOutlined />}
            aria-label="Zoom out"
            disabled={view.zoom <= 1}
            onClick={() => zoomBy(1 / ZOOM_STEP)}
          />
          <span className="sige-zoom-level">{Math.round(view.zoom * 100)}%</span>
          <Button
            type="text"
            icon={<ZoomInOutlined />}
            aria-label="Zoom in"
            disabled={view.zoom >= MAX_ZOOM}
            onClick={() => zoomBy(ZOOM_STEP)}
          />
        </div>
      </div>

      <div className="sige-tools">
        <Segmented<Tool>
          value={tool}
          onChange={setTool}
          options={[
            { label: 'Erase', value: 'erase' },
            { label: 'Bring back', value: 'restore' },
            { label: 'Move', value: 'move' },
          ]}
        />
        <div className="sige-history">
          <Button icon={<UndoOutlined />} disabled={!strokes.length} onClick={undo}>Undo</Button>
          <Button
            type="text"
            disabled={!strokes.length}
            onClick={() => {
              setBlank(false);
              setStrokes([]);
            }}
          >
            Start over
          </Button>
        </div>
        <div className="sige-size">
          <span id="sige-size-label">Size</span>
          <Slider
            min={4}
            max={60}
            value={size}
            onChange={setSize}
            tooltip={{ open: false }}
            ariaLabelledByForHandle="sige-size-label"
          />
          <span className="sige-size-sample" aria-hidden>
            <span style={{ width: size, height: size }} />
          </span>
        </div>
      </div>

      {blank && (
        <div className="sige-error" role="alert">Nothing is left to keep. Undo, or start over.</div>
      )}
    </Modal>
  );
};

export default SignatureEraser;
