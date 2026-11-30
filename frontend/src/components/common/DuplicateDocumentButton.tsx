import React from 'react';
import { Button, Popconfirm, message } from 'antd';
import { CopyOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { estimateService } from '../../services/estimateService';
import { invoiceService } from '../../services/invoiceService';

interface DuplicateDocumentButtonProps {
  type: 'invoice' | 'estimate';
  id: string;
  disabled?: boolean;
}

/** On an editor: copy the saved document into a new draft and open the copy */
const DuplicateDocumentButton: React.FC<DuplicateDocumentButtonProps> = ({ type, id, disabled }) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const duplicate = useMutation({
    mutationFn: async () => {
      if (type === 'invoice') {
        const copy = await invoiceService.duplicateInvoice(id);
        return { number: copy.invoice_number, path: `/invoices/${copy.id}/edit` };
      }
      const copy = await estimateService.duplicateEstimate(id);
      // Opens the standard or the insurance editor, whichever the copy needs
      return { number: copy.estimate_number, path: `/edit/estimate/${copy.id}` };
    },
    onSuccess: ({ number, path }) => {
      queryClient.invalidateQueries({ queryKey: ['documents'] });
      message.success(`Duplicated as ${number}`);
      navigate(path);
      // This button is at the bottom of a long page; the copy's number and dates are at the top
      window.scrollTo(0, 0);
    },
    onError: (error: any) => {
      message.error(error.response?.data?.detail || `Failed to duplicate ${type}`);
    },
  });

  return (
    <Popconfirm
      title={`Duplicate this ${type}?`}
      description="The copy is made from the last saved version and opens here. Changes you haven't saved will be lost."
      okText="Duplicate"
      cancelText="Cancel"
      onConfirm={() => duplicate.mutate()}
      disabled={disabled || duplicate.isPending}
      overlayStyle={{ maxWidth: 320 }}
    >
      <Button icon={<CopyOutlined />} loading={duplicate.isPending} disabled={disabled}>
        Duplicate
      </Button>
    </Popconfirm>
  );
};

export default DuplicateDocumentButton;
