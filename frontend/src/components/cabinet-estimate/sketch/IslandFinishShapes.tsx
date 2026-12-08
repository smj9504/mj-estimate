/**
 * The island's finish on the floor plan (islandFinish.islandShape): its
 * finished back and ends as a line just outside them — solid for shaker
 * frames, with a tick at each break between panels, dashed for beadboard,
 * none for a flat panel — and its decorative posts as small squares.
 * Drawn over the cabinets, never picked.
 */

import React from 'react';
import { Group, Line } from 'react-konva';
import type { IslandPanelStyle, IslandShape } from './islandFinish';

const PANEL_STROKE = '#8B5E3C';
const POST_FILL = '#6B4A2E';

interface Props {
  shape: IslandShape;
  style: IslandPanelStyle;
  /** Stage zoom, so lines keep their on-screen size. */
  zoom?: number;
}

const IslandFinishShapes: React.FC<Props> = ({ shape, style, zoom = 1 }) => {
  const px = 1 / zoom;
  const off = 2.5 * px;
  const tick = 4 * px;
  return (
    <Group listening={false}>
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
                    />
                  );
                })}
            </React.Fragment>
          );
        })}
      {shape.posts.map((post, i) => (
        <Line
          key={`post-${i}`}
          points={post.outline.flatMap((p) => [p.x, p.y])}
          closed
          fill={POST_FILL}
          stroke="#3E2A1A"
          strokeWidth={1}
          strokeScaleEnabled={false}
        />
      ))}
    </Group>
  );
};

export default IslandFinishShapes;
