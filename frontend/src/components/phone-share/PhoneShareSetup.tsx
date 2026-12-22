import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, Popconfirm, Space, Typography, message } from 'antd';
import { MobileOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { phoneShareService } from '../../services/phoneShareService';

const { Text, Paragraph } = Typography;

const Copyable: React.FC<{ value: string }> = ({ value }) => (
  <Text code copyable={{ text: value }} style={{ overflowWrap: 'anywhere' }}>{value}</Text>
);

/**
 * My Profile's setup for sending a PDF to the app from the iPhone share
 * sheet. iOS doesn't let a web app into the share sheet, so it is a shortcut
 * the person builds once, with a key of their own.
 */
const PhoneShareSetup: React.FC = () => {
  const queryClient = useQueryClient();
  // Shown until the page is left; the server keeps only its hash
  const [newKey, setNewKey] = useState<string | null>(null);

  const { data: status, isLoading } = useQuery({
    queryKey: ['phone-share-key'],
    queryFn: () => phoneShareService.getKey(),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['phone-share-key'] });

  const create = useMutation({
    mutationFn: () => phoneShareService.createKey(),
    onSuccess: (key) => { setNewKey(key); refresh(); },
    onError: (err: any) => message.error(err?.response?.data?.detail || "Couldn't make a key"),
  });
  const turnOff = useMutation({
    mutationFn: () => phoneShareService.deleteKey(),
    onSuccess: () => {
      setNewKey(null);
      refresh();
      message.success('Sharing from your iPhone is off');
    },
    onError: (err: any) => message.error(err?.response?.data?.detail || "Couldn't turn it off"),
  });

  return (
    <Card title={<Space><MobileOutlined />Share PDFs from iPhone</Space>} loading={isLoading}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Text>
          Send a PDF here straight from Mail, Gmail, Messages or Files: tap Share, then
          Send to SimpleWorks. It opens with the claim it belongs to, ready to save.
        </Text>

        {newKey && (
          <>
            <Alert
              type="info"
              showIcon
              message="Copy the key now. It won't be shown again."
              description="Do these steps on your iPhone, with this page open there."
            />
            <ol style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 12 }}>
              <li>
                Open the <Text strong>Shortcuts</Text> app, tap <Text strong>+</Text>, and name
                it <Text strong>Send to SimpleWorks</Text>.
              </li>
              <li>
                Tap the <Text strong>ⓘ</Text> button and turn on <Text strong>Show in Share Sheet</Text>.
                Go back, tap the input types after <Text strong>Receive</Text>, and leave
                only <Text strong>PDFs</Text> on.
              </li>
              <li>
                Add the action <Text strong>Get Contents of URL</Text>. Its URL is:
                <div style={{ marginTop: 4 }}><Copyable value={phoneShareService.uploadUrl()} /></div>
              </li>
              <li>
                Tap the arrow on that action. Set <Text strong>Method</Text> to <Text strong>POST</Text> and{' '}
                <Text strong>Request Body</Text> to <Text strong>Form</Text>, then add two fields:
                <ul style={{ paddingLeft: 18, marginTop: 4, display: 'grid', gap: 6 }}>
                  <li>
                    <Text strong>Text</Text>, named <Text code>key</Text>, with this value:
                    <div style={{ marginTop: 4 }}><Copyable value={newKey} /></div>
                  </li>
                  <li>
                    <Text strong>File</Text>, named <Text code>file</Text>, with the
                    value <Text strong>Shortcut Input</Text>
                  </li>
                </ul>
              </li>
              <li>
                Add the action <Text strong>Get Dictionary Value</Text> and type <Text code>url</Text> as
                the key.
              </li>
              <li>
                Add the action <Text strong>Open URLs</Text>. It opens the Dictionary Value.
              </li>
            </ol>
            <Paragraph type="secondary" style={{ margin: 0 }}>
              The first time you share, allow the shortcut to connect to SimpleWorks. If the
              page asks you to sign in, sign in once in that browser.
            </Paragraph>
          </>
        )}

        {!newKey && status?.has_key && (
          <Text type="secondary">
            {status.last_used_at
              ? `Last used ${dayjs(status.last_used_at).format('MMM D, YYYY h:mm A')}`
              : 'Set up, not used yet'}
          </Text>
        )}

        {status?.has_key ? (
          <Space wrap>
            <Popconfirm
              title="Make a new key?"
              description="Your shortcut stops working until you put the new key in it."
              okText="Make a new key"
              onConfirm={() => create.mutate()}
            >
              <Button loading={create.isPending}>Make a new key</Button>
            </Popconfirm>
            <Popconfirm
              title="Turn off sharing?"
              description="Your shortcut stops working. PDFs already sent stay."
              okText="Turn off"
              okButtonProps={{ danger: true }}
              onConfirm={() => turnOff.mutate()}
            >
              <Button danger loading={turnOff.isPending}>Turn off</Button>
            </Popconfirm>
          </Space>
        ) : (
          <Button type="primary" loading={create.isPending} onClick={() => create.mutate()}>
            Set up on iPhone
          </Button>
        )}
      </Space>
    </Card>
  );
};

export default PhoneShareSetup;
