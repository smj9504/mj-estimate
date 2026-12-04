import React, { useEffect, useRef } from 'react';
import { Button, ColorPicker, Drawer, Input, InputNumber, Segmented, Select, Slider, Space, Switch, Typography } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { AlignCenterOutlined, AlignLeftOutlined, AlignRightOutlined, DeleteOutlined } from '@ant-design/icons';
import type { TextEditOperation } from '../../services/pdfEditorService';
import { EDITOR_FONTS, editorFont, hasHangul } from './fonts';
import { shadowOf, splitLines } from './textLayout';

const { Text } = Typography;

interface Props {
  op: TextEditOperation | null;
  /** Identifies the edit shown, so switching edits starts the panel afresh */
  editKey: number | null;
  /** The change was just made (so typing should start at once) rather than opened again */
  fresh: boolean;
  onChange: (patch: Partial<TextEditOperation>) => void;
  onMatchSize: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const Field: React.FC<{ label: string; children: React.ReactNode; hint?: React.ReactNode }> = ({ label, children, hint }) => (
  <div>
    <Text strong style={{ display: 'block', marginBottom: 4 }}>
      {label}
    </Text>
    {children}
    {hint && (
      <Text type="secondary" style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
        {hint}
      </Text>
    )}
  </div>
);

const near = (a: number | undefined, b: number | undefined) => Math.abs((a ?? 0) - (b ?? 0)) < 0.05;

/** Side panel for one "change text" edit. The page stays usable behind it so the text can be dragged. */
const ReplaceTextPanel: React.FC<Props> = ({ op, editKey, fresh, onChange, onMatchSize, onDelete, onClose }) => {
  const multiLine = !!op && splitLines(op.text || '').length > 1;
  const textRef = useRef<TextAreaRef>(null);
  // The old text has been read in as the starting text (and not typed over yet)
  const prefilled = !!op && !!op.old_text && op.text === op.old_text && !op.text_touched;
  // A new change: type straight away. An existing one: leave the arrow keys to nudge it.
  const focusIfNew = () => {
    if (!fresh) return;
    textRef.current?.focus();
    if (prefilled) textRef.current?.resizableTextArea?.textArea?.select();
  };
  useEffect(() => {
    // switching to another change while the panel is already open
    const t = window.setTimeout(focusIfNew, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editKey]);

  // The old text has just been read in: select it, so typing replaces it and
  // arrow keys or a click let it be edited instead
  useEffect(() => {
    if (!prefilled) return;
    const area = textRef.current?.resizableTextArea?.textArea;
    if (area && document.activeElement === area) area.select();
  }, [prefilled, op?.old_text]);

  const presets = op?.detected_colors?.length
    ? [{ label: 'From the old text', colors: op.detected_colors }, { label: 'Basic', colors: ['#FFFFFF', '#000000'] }]
    : [{ label: 'Basic', colors: ['#FFFFFF', '#000000'] }];

  const korean = hasHangul(op?.text);
  const font = editorFont(op?.font_family);
  const shadow = op ? shadowOf(op) : null;
  const detected = op?.detected_shadow;
  const shadowMatchesOld =
    !!detected &&
    !!shadow &&
    near(shadow.dx, detected.dx) &&
    near(shadow.dy, detected.dy) &&
    near(shadow.blur, detected.blur) &&
    near(shadow.opacity, detected.opacity);
  const maxBlur = Math.max(10, Math.round((op?.font_size || 12) * 0.3));

  return (
    <Drawer
      title="Change text"
      placement="right"
      width={380}
      mask={false}
      // The new-text box takes focus instead (for a new change), so typing starts at once
      autoFocus={false}
      afterOpenChange={(open) => open && focusIfNew()}
      open={!!op}
      onClose={onClose}
      destroyOnClose
      footer={
        <Space style={{ width: '100%', justifyContent: 'space-between' }}>
          <Button danger icon={<DeleteOutlined />} onClick={onDelete}>
            Undo this change
          </Button>
          <Button type="primary" onClick={onClose}>
            Done
          </Button>
        </Space>
      }
    >
      {op && (
        <Space key={editKey ?? undefined} direction="vertical" size="middle" style={{ width: '100%' }}>
          <Field
            label="New text"
            hint={
              prefilled
                ? 'Filled in with the old text, read from the picture. Type to replace it, or click into it to change a part.'
                : 'Leave it empty to just erase the old text. Enter starts a new line.'
            }
          >
            <Input.TextArea
              ref={textRef}
              aria-label="New text"
              value={op.text}
              autoSize={{ minRows: 2, maxRows: 6 }}
              onChange={(e) => onChange({ text: e.target.value })}
              placeholder="Type the new text"
            />
          </Field>

          <Field
            label="Font"
            hint={
              korean && !font.hangul
                ? undefined
                : op.matched_font && op.matched_font === op.font_family
                  ? 'The closest to the old letters.'
                  : op.matched_font
                    ? `Closest to the old letters: ${editorFont(op.matched_font).label}.`
                    : korean
                      ? 'Korean text needs a Korean font.'
                      : undefined
            }
          >
            <Select
              aria-label="Font"
              value={op.font_family}
              onChange={(font_family) => onChange({ font_family })}
              style={{ width: '100%' }}
              options={EDITOR_FONTS.map((f) => ({
                value: f.id,
                disabled: korean && !f.hangul,
                title: korean && !f.hangul ? 'Has no Korean letters' : undefined,
                label: <span style={{ fontFamily: f.css, fontWeight: f.weight ?? 400, fontSize: 16 }}>{f.label}</span>,
              }))}
            />
          </Field>

          <Field
            label="Size"
            hint={op.auto_size ? 'Matching the old text; typing more makes it smaller to fit.' : undefined}
          >
            <Space>
              <InputNumber
                aria-label="Font size"
                min={4}
                max={400}
                step={0.5}
                value={op.font_size}
                onChange={(v) => v && onChange({ font_size: v, auto_size: false })}
              />
              <Button onClick={onMatchSize} disabled={op.auto_size || !op.detected_cap_height}>
                Match old size
              </Button>
            </Space>
          </Field>

          <Space size="large" wrap>
            <Field label="Color">
              <ColorPicker
                value={op.color}
                presets={presets}
                onChange={(c) => onChange({ color: c.toHexString().toUpperCase() })}
                showText
              />
            </Field>
            <Field label="Align">
              <Segmented
                value={op.align || 'center'}
                onChange={(align) => onChange({ align: align as TextEditOperation['align'] })}
                options={[
                  { value: 'left', icon: <AlignLeftOutlined />, title: 'Left' },
                  { value: 'center', icon: <AlignCenterOutlined />, title: 'Center' },
                  { value: 'right', icon: <AlignRightOutlined />, title: 'Right' },
                ]}
              />
            </Field>
          </Space>

          {multiLine && (
            <Field label="Line spacing">
              <InputNumber
                aria-label="Line spacing"
                min={0.6}
                max={3}
                step={0.05}
                value={Math.round((op.line_height || 1.15) * 100) / 100}
                onChange={(v) => v && onChange({ line_height: v })}
              />
            </Field>
          )}

          <Field
            label="Drop shadow"
            hint={
              op.shadow && shadowMatchesOld
                ? 'Matched to the old text’s shadow.'
                : !op.shadow && detected
                  ? 'The old text had a shadow; switch this on to match it.'
                  : undefined
            }
          >
            <Space direction="vertical" style={{ width: '100%' }}>
              <Space>
                <Switch
                  aria-label="Drop shadow"
                  checked={!!op.shadow}
                  onChange={(on) =>
                    onChange(
                      on && detected && op.shadow_dx === undefined
                        ? {
                            shadow: true,
                            shadow_dx: detected.dx,
                            shadow_dy: detected.dy,
                            shadow_blur: detected.blur,
                            shadow_opacity: detected.opacity,
                          }
                        : { shadow: on },
                    )
                  }
                />
                {op.shadow && detected && !shadowMatchesOld && (
                  <Button
                    size="small"
                    onClick={() =>
                      onChange({
                        shadow_dx: detected.dx,
                        shadow_dy: detected.dy,
                        shadow_blur: detected.blur,
                        shadow_opacity: detected.opacity,
                      })
                    }
                  >
                    Match old shadow
                  </Button>
                )}
              </Space>
              {op.shadow && shadow && (
                <>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Softness
                    </Text>
                    <Slider
                      aria-label="Shadow softness"
                      min={0}
                      max={maxBlur}
                      step={0.1}
                      value={Math.min(maxBlur, shadow.blur)}
                      onChange={(v) => onChange({ ...shadowFields(shadow), shadow_blur: v })}
                    />
                  </div>
                  <div>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Darkness
                    </Text>
                    <Slider
                      aria-label="Shadow darkness"
                      min={0}
                      max={100}
                      value={Math.round(shadow.opacity * 100)}
                      onChange={(v) => onChange({ ...shadowFields(shadow), shadow_opacity: v / 100 })}
                    />
                  </div>
                  <Space>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      Offset
                    </Text>
                    <InputNumber
                      aria-label="Shadow offset right"
                      size="small"
                      step={0.5}
                      value={shadow.dx}
                      prefix="→"
                      title="Right, in points"
                      style={{ width: 90 }}
                      onChange={(v) => v !== null && onChange({ ...shadowFields(shadow), shadow_dx: v })}
                    />
                    <InputNumber
                      aria-label="Shadow offset down"
                      size="small"
                      step={0.5}
                      value={shadow.dy}
                      prefix="↓"
                      title="Down, in points"
                      style={{ width: 90 }}
                      onChange={(v) => v !== null && onChange({ ...shadowFields(shadow), shadow_dy: v })}
                    />
                  </Space>
                </>
              )}
            </Space>
          </Field>

          <Field
            label="Old text"
            hint={
              op.fill === 'image'
                ? 'Painted out with the background around it.'
                : op.fill === 'color'
                  ? 'Covered with a flat box of this color.'
                  : 'Left as it is (the new text goes on top).'
            }
          >
            <Space wrap>
              <Segmented
                value={op.fill || 'image'}
                onChange={(fill) => onChange({ fill: fill as TextEditOperation['fill'] })}
                options={[
                  { value: 'image', label: 'Blend in' },
                  { value: 'color', label: 'Solid box' },
                  { value: 'none', label: 'Keep' },
                ]}
              />
              {op.fill === 'color' && (
                <ColorPicker
                  value={op.fill_color}
                  onChange={(c) => onChange({ fill_color: c.toHexString().toUpperCase() })}
                />
              )}
            </Space>
          </Field>

          <Text type="secondary" style={{ fontSize: 12 }}>
            Drag the new text on the page to move it. Arrow keys nudge it; hold Shift for bigger steps.
          </Text>
        </Space>
      )}
    </Drawer>
  );
};

/** All four shadow numbers, so changing one never leaves the others to the server's old defaults */
function shadowFields(s: { dx: number; dy: number; blur: number; opacity: number }): Partial<TextEditOperation> {
  return { shadow_dx: s.dx, shadow_dy: s.dy, shadow_blur: s.blur, shadow_opacity: s.opacity };
}

export default ReplaceTextPanel;
