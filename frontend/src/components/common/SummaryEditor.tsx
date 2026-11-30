import React, { useRef } from 'react';
import { Button, Card, Input, InputNumber, Row, Space, Switch, Tooltip } from 'antd';
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { SummaryBlock, SummaryLine, addUp, newBlock, newLine } from '../../utils/documentSummary';

interface SummaryEditorProps {
  document: 'invoice' | 'estimate';
  /** null: no summary on the document */
  blocks: SummaryBlock[] | null;
  onChange: (blocks: SummaryBlock[] | null) => void;
  /** The document's sections, to start the amounts from */
  sections: { title: string; amount: number }[];
}

const money = (value: number) =>
  `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The summary printed below the totals: blocks of amounts or text, in order */
const SummaryEditor: React.FC<SummaryEditorProps> = ({ document, blocks, onChange, sections }) => {
  // Turned off and on again, what was written comes back
  const turnedOff = useRef<SummaryBlock[] | null>(null);

  const sectionLines = (): SummaryLine[] =>
    sections.map(section => ({ label: section.title, amount: section.amount, is_deduction: false }));

  const toggle = (on: boolean) => {
    if (!on) {
      turnedOff.current = blocks;
      onChange(null);
      return;
    }
    const lines = sectionLines();
    onChange(turnedOff.current || [
      { ...newBlock('amounts'), title: 'Summary', lines: lines.length > 0 ? lines : [newLine()] },
    ]);
  };

  const list = blocks || [];
  const updateBlock = (index: number, patch: Partial<SummaryBlock>) =>
    onChange(list.map((block, i) => (i === index ? { ...block, ...patch } : block)));
  const updateLine = (index: number, lineIndex: number, patch: Partial<SummaryLine>) =>
    updateBlock(index, {
      lines: list[index].lines.map((line, i) => (i === lineIndex ? { ...line, ...patch } : line)),
    });
  const move = (index: number, by: number) => {
    const next = [...list];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onChange(next);
  };

  const renderAmounts = (block: SummaryBlock, index: number) => {
    const sums = addUp(block);
    return (
      <Space direction="vertical" style={{ width: '100%' }}>
        {block.lines.map((line, lineIndex) => (
          <div key={lineIndex} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Input
              value={line.label}
              maxLength={255}
              placeholder={line.is_deduction ? 'Deduction' : 'Description'}
              aria-label={line.is_deduction ? 'Deduction' : 'Description'}
              onChange={e => updateLine(index, lineIndex, { label: e.target.value })}
              // On a phone, a line of its own
              style={{ flex: '1 1 220px', minWidth: 0 }}
            />
            <InputNumber
              value={line.amount || null}
              min={line.is_deduction ? 0 : undefined}
              precision={2}
              placeholder="0.00"
              prefix={line.is_deduction ? '-$' : '$'}
              aria-label={line.is_deduction ? 'Amount taken off' : 'Amount'}
              onChange={value => updateLine(index, lineIndex, { amount: value || 0 })}
              style={{ width: 136, flex: 'none' }}
            />
            <Button
              type="text"
              icon={<DeleteOutlined />}
              aria-label="Remove line"
              onClick={() => updateBlock(index, { lines: block.lines.filter((_, i) => i !== lineIndex) })}
            />
          </div>
        ))}
        <Space wrap size={8}>
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => updateBlock(index, { lines: [...block.lines, newLine()] })}
          >
            Line
          </Button>
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => updateBlock(index, { lines: [...block.lines, newLine(true)] })}
          >
            Deduction
          </Button>
          {sections.length > 0 && (
            <Tooltip title="Replaces these lines with each section's name and current amount. Deductions stay. It doesn't follow later changes.">
              <Button
                size="small"
                onClick={() => updateBlock(index, {
                  lines: [...sectionLines(), ...block.lines.filter(line => line.is_deduction)],
                })}
              >
                Fill from sections
              </Button>
            </Tooltip>
          )}
        </Space>
        <Input
          value={block.total_label}
          maxLength={255}
          placeholder="Total name, e.g. Work Completed to Date"
          aria-label="Total name"
          onChange={e => updateBlock(index, { total_label: e.target.value })}
        />
        {(sums.showSubtotal || sums.showTotal) && (
          <div style={{ padding: '8px 12px', background: '#fafafa', borderRadius: 4 }}>
            {sums.showSubtotal && (
              <Row justify="space-between" wrap={false}>
                <span>Subtotal:</span>
                <span>{money(sums.subtotal)}</span>
              </Row>
            )}
            {sums.showTotal && (
              <Row justify="space-between" wrap={false} style={{ fontWeight: 'bold', gap: 12 }}>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{block.total_label.trim() || 'Total'}:</span>
                <span>{money(sums.total)}</span>
              </Row>
            )}
          </div>
        )}
      </Space>
    );
  };

  return (
    <Card
      title="Summary"
      style={{ marginBottom: 24 }}
      extra={<Switch checked={!!blocks} onChange={toggle} aria-label={`Show a summary on the ${document}`} />}
    >
      <div style={{ color: '#666', marginBottom: blocks ? 16 : 0 }}>
        {blocks
          ? `Printed below the totals, with a line between blocks. It doesn't change the ${document}'s total.`
          : `Off: the ${document} prints without a summary.`}
      </div>
      {blocks && (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          {list.map((block, index) => (
            <div key={index} style={{ padding: 12, border: '1px solid #f0f0f0', borderRadius: 4 }}>
              <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                <Input
                  value={block.title}
                  maxLength={255}
                  placeholder="Heading (optional)"
                  aria-label="Block heading"
                  onChange={e => updateBlock(index, { title: e.target.value })}
                  style={{ flex: 1, minWidth: 0, fontWeight: 'bold' }}
                />
                <Button type="text" icon={<ArrowUpOutlined />} aria-label="Move block up"
                  disabled={index === 0} onClick={() => move(index, -1)} />
                <Button type="text" icon={<ArrowDownOutlined />} aria-label="Move block down"
                  disabled={index === list.length - 1} onClick={() => move(index, 1)} />
                <Button type="text" danger icon={<DeleteOutlined />} aria-label="Remove block"
                  onClick={() => onChange(list.filter((_, i) => i !== index))} />
              </div>
              {block.type === 'text' ? (
                <Input.TextArea
                  value={block.text}
                  maxLength={10000}
                  autoSize={{ minRows: 2, maxRows: 10 }}
                  placeholder="Text"
                  aria-label="Block text"
                  onChange={e => updateBlock(index, { text: e.target.value })}
                />
              ) : renderAmounts(block, index)}
            </div>
          ))}
          <Space wrap>
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => onChange([...list, newBlock('amounts')])}>
              Add amounts
            </Button>
            <Button type="dashed" icon={<PlusOutlined />} onClick={() => onChange([...list, newBlock('text')])}>
              Add text
            </Button>
          </Space>
        </Space>
      )}
    </Card>
  );
};

export default SummaryEditor;
