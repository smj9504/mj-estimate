/**
 * The annotator's "Signature on file": the client's signature and initials kept
 * on the client, put on the document with the client not there. Whoever does it
 * confirms the client allowed it, and the claim's activity log says who did
 * (backend water_mitigation/signature_on_file.py).
 */

import React, { useState } from 'react';
import { Button, Checkbox, Popover } from 'antd';
import { SignatureOutlined } from '@ant-design/icons';
import { keptLine } from '../../client/ClientSignatureOnFile';
import { onFileAuthorization } from '../../contract/signatureLines';
import type { SignatureOnFileKind, SignaturesOnFile } from '../../../types/client';

interface Props {
  onFile: SignaturesOnFile;
  /** Whose signature it is */
  signerName: string;
  authorized: boolean;
  onAuthorize: (authorized: boolean) => void;
  /** The client's lines still empty; 0 for a document with none */
  emptyLines: number;
  onFill: () => void;
  /** Put it on this page, to be dragged into place */
  onPlace: (kind: SignatureOnFileKind) => void;
}

const WMSignatureOnFile: React.FC<Props> = ({
  onFile, signerName, authorized, onAuthorize, emptyLines, onFill, onPlace,
}) => {
  const [open, setOpen] = useState(false);
  const { signature, initial } = onFile;
  const shown = signature || initial;
  if (!shown) return null;

  const then = (act: () => void) => () => {
    setOpen(false);
    act();
  };

  return (
    <Popover
      trigger="click"
      placement="bottom"
      open={open}
      onOpenChange={setOpen}
      content={(
        <div className="wdc-onfile-pop">
          <div className="wdc-onfile-marks">
            {signature && <img className="wdc-onfile-sig" src={signature.image} alt={`${signerName}'s signature on file`} />}
            {initial && <img className="wdc-onfile-initials" src={initial.image} alt={`${signerName}'s initials on file`} />}
          </div>
          <p className="wdc-hint">{keptLine(shown)}</p>
          <Checkbox checked={authorized} onChange={e => onAuthorize(e.target.checked)}>
            {onFileAuthorization(signerName)}
          </Checkbox>
          <div className="wdc-onfile-actions">
            {emptyLines > 0 && (
              <Button type="primary" disabled={!authorized} onClick={then(onFill)}>
                Fill the client&apos;s lines
              </Button>
            )}
            {signature && (
              <Button type={emptyLines > 0 ? 'default' : 'primary'} disabled={!authorized} onClick={then(() => onPlace('signature'))}>
                Place signature on this page
              </Button>
            )}
            {initial && (
              <Button disabled={!authorized} onClick={then(() => onPlace('initial'))}>
                Place initials on this page
              </Button>
            )}
          </div>
        </div>
      )}
    >
      <Button size="small" icon={<SignatureOutlined />}>Signature on file</Button>
    </Popover>
  );
};

export default WMSignatureOnFile;
