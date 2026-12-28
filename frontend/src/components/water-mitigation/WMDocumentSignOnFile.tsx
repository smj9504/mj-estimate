/**
 * Create document, from a contract template: sign the client's lines with the
 * signature they have on file. The document then opens in the annotator with
 * them signed, to be checked and saved. With none on file yet, it's added here.
 */

import React, { useState } from 'react';
import { Button, Checkbox } from 'antd';
import { ClientSignatureSheet, keptLine } from '../client/ClientSignatureOnFile';
import { onFileAuthorization } from '../contract/signatureLines';
import type { SignaturesOnFile } from '../../types/client';

interface Props {
  clientId: string;
  clientName: string;
  onFile: SignaturesOnFile;
  signerName: string;
  /** The template has a signature line for the client */
  hasLine: boolean;
  /** It has initials lines for them too */
  hasInitialLine: boolean;
  signing: boolean;
  onSigning: (signing: boolean) => void;
  authorized: boolean;
  onAuthorize: (authorized: boolean) => void;
}

const WMDocumentSignOnFile: React.FC<Props> = ({
  clientId, clientName, onFile, signerName, hasLine, hasInitialLine, signing, onSigning, authorized, onAuthorize,
}) => {
  const [sheetOpen, setSheetOpen] = useState(false);
  const { signature, initial } = onFile;

  const body = () => {
    if (!hasLine) {
      return (
        <p className="wdc-hint">
          This template has no line for the client&apos;s signature.
          {signature && ' The one on file can be placed by hand in the annotator.'}
        </p>
      );
    }
    if (!signature) {
      return (
        <div className="wdc-onfile-none">
          <span>{clientName} has no signature on file.</span>
          <Button onClick={() => setSheetOpen(true)}>Add one</Button>
        </div>
      );
    }
    return (
      <>
        <Checkbox checked={signing} onChange={e => onSigning(e.target.checked)}>
          Sign the client&apos;s lines with {signerName}&apos;s signature on file
        </Checkbox>
        {signing && (
          <div className="wdc-onfile">
            <div className="wdc-onfile-marks">
              <img className="wdc-onfile-sig" src={signature.image} alt={`${signerName}'s signature on file`} />
              {hasInitialLine && initial && (
                <img className="wdc-onfile-initials" src={initial.image} alt={`${signerName}'s initials on file`} />
              )}
            </div>
            <p className="wdc-hint">
              {keptLine(signature)}. Their date lines get today&apos;s date.
              {hasInitialLine && !initial && ' There are no initials on file, so the initials lines are left to sign.'}
            </p>
            <Checkbox checked={authorized} onChange={e => onAuthorize(e.target.checked)}>
              {onFileAuthorization(signerName)}
            </Checkbox>
          </div>
        )}
      </>
    );
  };

  return (
    <section className="wdc-sign" aria-labelledby="wdc-sign-head">
      <h3 className="wdc-section-head" id="wdc-sign-head">Client&apos;s signature</h3>
      {body()}
      <ClientSignatureSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        clientId={clientId}
        clientName={clientName}
      />
    </section>
  );
};

export default WMDocumentSignOnFile;
