import React from 'react';
import { Col, Input, InputNumber, Row, Select, Switch } from 'antd';
import { DEPOSIT_NAMES, DepositTerms, NEW_DEPOSIT, depositAmount, depositStillDue } from '../../utils/deposit';
import { roundCurrency } from '../../utils/money';

interface DepositFieldsProps {
  document: 'invoice' | 'estimate';
  deposit: DepositTerms | null;
  onChange: (deposit: DepositTerms | null) => void;
  /** What turning it on starts with, when there's already something to go by */
  startWith?: () => DepositTerms;
  total: number;
  /** An invoice's payments so far */
  totalPaid?: number;
  /** An estimate's other scheduled payments */
  otherPayments?: number;
}

const money = (value: number) =>
  `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const fieldLabel: React.CSSProperties = { display: 'block', marginBottom: 4 };

/** The deposit switch and its terms. Off: the document says nothing about a deposit. */
const DepositFields: React.FC<DepositFieldsProps> = ({
  document,
  deposit,
  onChange,
  startWith,
  total,
  totalPaid = 0,
  otherPayments = 0,
}) => {
  const amount = depositAmount(deposit, total);
  const stillDue = depositStillDue(deposit, total, totalPaid);
  const remaining = Math.max(0, roundCurrency(total - amount - otherPayments));
  const update = (patch: Partial<DepositTerms>) => deposit && onChange({ ...deposit, ...patch });

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontWeight: 'bold' }}>Deposit / Down Payment</span>
        <Switch
          checked={!!deposit}
          onChange={checked => onChange(checked ? (startWith ? startWith() : { ...NEW_DEPOSIT }) : null)}
          aria-label={`Show a deposit on the ${document}`}
        />
      </div>

      {deposit && (
        <div style={{ marginTop: 12 }}>
          {/* The fields with a Select aren't <label>s: picking an option would click it open again */}
          <Row gutter={[12, 12]}>
            <Col xs={24} sm={12}>
              <div>
                <span style={fieldLabel}>Called</span>
                <Select
                  value={deposit.label}
                  onChange={label => update({ label })}
                  style={{ width: '100%' }}
                  aria-label="What the deposit is called"
                  options={DEPOSIT_NAMES.map(name => ({ label: name, value: name }))}
                />
              </div>
            </Col>
            <Col xs={24} sm={12}>
              <div>
                <span style={fieldLabel}>Amount</span>
                <InputNumber
                  style={{ width: '100%' }}
                  min={0}
                  max={deposit.type === 'percentage' ? 100 : undefined}
                  precision={2}
                  value={deposit.value || null}
                  placeholder="0"
                  onChange={value => update({ value: value || 0 })}
                  aria-label="Deposit amount"
                  addonAfter={
                    <Select
                      value={deposit.type}
                      // 30 and 5,000 don't carry over: a percentage isn't dollars
                      onChange={type => update({ type, value: 0 })}
                      style={{ width: 60 }}
                      popupMatchSelectWidth={false}
                      aria-label="Deposit in percent or dollars"
                      options={[
                        { label: '%', value: 'percentage' },
                        { label: '$', value: 'fixed' },
                      ]}
                    />
                  }
                />
              </div>
            </Col>
            <Col xs={24} sm={12}>
              <label>
                <span style={fieldLabel}>{deposit.label} due</span>
                <Input
                  value={deposit.due_label || ''}
                  maxLength={100}
                  placeholder="Upon signing"
                  onChange={e => update({ due_label: e.target.value })}
                />
              </label>
            </Col>
            <Col xs={24} sm={12}>
              <label>
                <span style={fieldLabel}>Remaining balance due</span>
                <Input
                  value={deposit.balance_due_label || ''}
                  maxLength={100}
                  placeholder={document === 'invoice' ? 'Invoice due date' : 'Upon completion'}
                  onChange={e => update({ balance_due_label: e.target.value })}
                />
              </label>
            </Col>
          </Row>

          {document === 'invoice' && (
            <div style={{ marginTop: 8, color: '#666', fontSize: 12 }}>
              {deposit.balance_due_label?.trim()
                ? `The invoice shows "${deposit.balance_due_label.trim()}" in place of its due date. Clear it to use the date.`
                : 'The remaining balance is due on the invoice due date.'}
            </div>
          )}

          <div style={{ marginTop: 12, padding: '8px 12px', background: '#fafafa', borderRadius: 4 }}>
            {amount === 0 ? (
              <span>Enter an amount to show it on the {document}.</span>
            ) : stillDue === 0 ? (
              <span>The payments cover it, so the {document} doesn't ask for it.</span>
            ) : (
              <>
                <Row justify="space-between">
                  <span>{deposit.label} Due:</span>
                  <strong>{money(stillDue)}</strong>
                </Row>
                {remaining > 0 && (
                  <Row justify="space-between">
                    <span>Remaining Balance:</span>
                    <strong>{money(remaining)}</strong>
                  </Row>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default DepositFields;
