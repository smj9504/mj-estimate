/**
 * The island's finish on the floor plan (islandFinish.islandShape): its
 * finished back and ends as a line just outside them — solid for shaker
 * frames, with a tick at each break between panels, dashed for beadboard,
 * none for a flat panel — and its decorative posts as small squares.
 *
 * Drawn only, on the PDF's plan. On the Sketch (`editing`), the posts are
 * placed by hand: a post drags along the island's finished sides
 * (islandShape's postAt catches corners and panel breaks), a click picks it
 * for Delete, and while the island is picked each corner and panel break
 * with no post shows dashed, to click for one.
 */

import React, { useRef, useState } from 'react';
import type Konva from 'konva';
import { Group, Line } from 'react-konva';
import type { IslandPanelStyle, IslandPost, IslandShape } from './islandFinish';

const PANEL_STROKE = '#8B5E3C';
const POST_FILL = '#6B4A2E';
const PICKED = '#1677ff';

/** What the Sketch does with the posts; see CabinetSketchEditor. */
export interface IslandPostEditing {
  /** The post picked (its index in shape.posts), drawn picked. */
  picked: number | null;
  /** Show where a post could be added (shape.postSpots). */
  showSpots: boolean;
  onPick: (i: number) => void;
  onMove: (i: number, to: IslandPost) => void;
  onAdd: (spot: IslandPost) => void;
}

interface Props {
  shape: IslandShape;
  style: IslandPanelStyle;
  /** Stage zoom, so lines keep their on-screen size. */
  zoom?: number;
  editing?: IslandPostEditing;
}

const pointsOf = (outline: { x: number; y: number }[]) => outline.flatMap((p) => [p.x, p.y]);

const setCursor = (e: Konva.KonvaEventObject<MouseEvent>, cursor: string) => {
  const container = e.target.getStage()?.container();
  if (container) container.style.cursor = cursor;
};

const IslandFinishShapes: React.FC<Props> = ({ shape, style, zoom = 1, editing }) => {
  const px = 1 / zoom;
  const off = 2.5 * px;
  const tick = 4 * px;
  const groupRef = useRef<Konva.Group>(null);
  // The post being dragged and where it would stand: drawn there until it is let go.
  const [drag, setDrag] = useState<{ i: number; to: IslandPost } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;

  return (
    <Group ref={groupRef} listening={!!editing}>
      {style !== 'flat' &&
        shape.faces.map((f, i) => {
          const along = { x: f.b.x - f.a.x, y: f.b.y - f.a.y };
          const length = Math.hypot(along.x, along.y) || 1;
          const u = { x: along.x / length, y: along.y / length };
          const a = { x: f.a.x + f.out.x * off, y: f.a.y + f.out.y * off };
          const b = { x: f.b.x + f.out.x * off, y: f.b.y + f.out.y * off };
          return (
            <React.Fragment key={`face-${i}`}>
              <Line
                points={[a.x, a.y, b.x, b.y]}
                stroke={PANEL_STROKE}
                strokeWidth={1.5}
                strokeScaleEnabled={false}
                dash={style === 'beadboard' ? [2 * px, 2 * px] : undefined}
                listening={false}
              />
              {style === 'shaker' &&
                f.breaks.map((t) => {
                  const p = { x: a.x + u.x * t, y: a.y + u.y * t };
                  return (
                    <Line
                      key={t}
                      points={[p.x - f.out.x * tick, p.y - f.out.y * tick, p.x + f.out.x * tick, p.y + f.out.y * tick]}
                      stroke={PANEL_STROKE}
                      strokeWidth={1}
                      strokeScaleEnabled={false}
                      listening={false}
                    />
                  );
                })}
            </React.Fragment>
          );
        })}
      {editing?.showSpots &&
        shape.postSpots.map((spot, k) => (
          <Line
            key={`spot-${k}`}
            name="island-post-spot"
            points={pointsOf(spot.outline)}
            closed
            fill="rgba(107, 74, 46, 0.08)"
            stroke={POST_FILL}
            strokeWidth={1}
            strokeScaleEnabled={false}
            dash={[3 * px, 2 * px]}
            hitStrokeWidth={8}
            onMouseDown={(e) => {
              e.cancelBubble = true;
            }}
            onClick={(e) => {
              e.cancelBubble = true;
              if (e.evt.button === 0) editing.onAdd(spot);
            }}
            onMouseEnter={(e) => setCursor(e, 'copy')}
            onMouseLeave={(e) => setCursor(e, '')}
          />
        ))}
      {shape.posts.map((post, i) => {
        const shown = drag?.i === i ? drag.to : post;
        const picked = editing?.picked === i || drag?.i === i;
        return (
          <Line
            key={`post-${i}`}
            name="island-post"
            points={pointsOf(shown.outline)}
            closed
            fill={POST_FILL}
            stroke={picked ? PICKED : '#3E2A1A'}
            strokeWidth={picked ? 2 : 1}
            strokeScaleEnabled={false}
            hitStrokeWidth={6}
            listening={!!editing}
            draggable={!!editing}
            onMouseDown={(e) => {
              e.cancelBubble = true;
            }}
            onClick={(e) => {
              e.cancelBubble = true;
              if (e.evt.button === 0) editing?.onPick(i);
            }}
            onDragStart={(e) => {
              e.cancelBubble = true;
              editing?.onPick(i);
            }}
            onDragMove={(e) => {
              e.cancelBubble = true;
              // The square stays drawn where the island takes it, not under the pointer.
              e.target.position({ x: 0, y: 0 });
              const at = groupRef.current?.getRelativePointerPosition();
              const to = at ? shape.postAt(at) : null;
              if (to) setDrag({ i, to });
            }}
            onDragEnd={(e) => {
              e.cancelBubble = true;
              e.target.position({ x: 0, y: 0 });
              const done = dragRef.current;
              setDrag(null);
              if (done && done.i === i) editing?.onMove(i, done.to);
            }}
            onMouseEnter={(e) => editing && setCursor(e, 'grab')}
            onMouseLeave={(e) => editing && setCursor(e, '')}
          />
        );
      })}
    </Group>
  );
};

export default IslandFinishShapes;
