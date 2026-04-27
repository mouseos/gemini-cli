/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type React from 'react';
import { useState, useCallback } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { RadioButtonSelect } from '../components/shared/RadioButtonSelect.js';
import { TextInput } from '../components/shared/TextInput.js';
import { useTextBuffer } from '../components/shared/text-buffer.js';
import { useUIState } from '../contexts/UIStateContext.js';
import {
  AuthType,
  type Config,
} from '@mouseos/gemini-cli-plus-core';

interface AddAccountDialogProps {
  config: Config;
  initialLabel?: string;
  onDone: () => void;
}

type Step = 'select-type' | 'input-api-key' | 'input-label' | 'done';

export function AddAccountDialog({
  config,
  initialLabel,
  onDone,
}: AddAccountDialogProps): React.JSX.Element {
  const [step, setStep] = useState<Step>('select-type');
  const [selectedAuthType, setSelectedAuthType] = useState<AuthType | null>(
    null,
  );
  const [apiKey, setApiKey] = useState('');
  const [resultMessage, setResultMessage] = useState('');
  const { terminalWidth } = useUIState();
  const viewportWidth = terminalWidth - 8;

  const apiKeyBuffer = useTextBuffer({
    initialText: '',
    initialCursorOffset: 0,
    viewport: { width: viewportWidth, height: 4 },
    inputFilter: (text) =>
      text.replace(/[^a-zA-Z0-9_.-]/g, '').replace(/[\r\n]/g, ''),
    singleLine: true,
  });

  const labelBuffer = useTextBuffer({
    initialText: initialLabel || '',
    initialCursorOffset: initialLabel?.length || 0,
    viewport: { width: viewportWidth, height: 4 },
    inputFilter: (text) => text.replace(/[\r\n]/g, ''),
    singleLine: true,
  });

  const authTypeItems = [
    {
      label: 'Gemini API Key',
      value: AuthType.USE_GEMINI,
      key: AuthType.USE_GEMINI,
    },
    {
      label: 'Sign in with Google (OAuth)',
      value: AuthType.LOGIN_WITH_GOOGLE,
      key: AuthType.LOGIN_WITH_GOOGLE,
    },
  ];

  const handleAuthTypeSelect = useCallback(
    (value: string) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
      const authType = value as AuthType;
      setSelectedAuthType(authType);

      if (authType === AuthType.USE_GEMINI) {
        setStep('input-api-key');
      } else if (authType === AuthType.LOGIN_WITH_GOOGLE) {
        // For OAuth, go directly to label step then trigger OAuth flow
        setStep('input-label');
      }
    },
    [],
  );

  const handleApiKeySubmit = useCallback(
    (value: string) => {
      if (!value.trim()) return;
      setApiKey(value.trim());
      setStep('input-label');
    },
    [],
  );

  const handleLabelSubmit = useCallback(
    async (label: string) => {
      const am = config.getAccountManager?.();
      if (!am) {
        setResultMessage('Error: AccountManager not initialized.');
        setStep('done');
        return;
      }

      try {
        const account = await am.addAccount(selectedAuthType!, {
          label: label.trim() || undefined,
          apiKey: selectedAuthType === AuthType.USE_GEMINI ? apiKey : undefined,
        });

        // If this is the first or only account, make it active
        if (am.listAccounts().length === 1) {
          am.setActiveAccountId(account.id);
        }

        setResultMessage(
          `Account "${account.id}"${label ? ` (${label.trim()})` : ''} added with priority ${account.priority}.`,
        );
      } catch (error) {
        setResultMessage(
          `Error adding account: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      setStep('done');
    },
    [config, selectedAuthType, apiKey],
  );

  if (step === 'select-type') {
    return (
      <Box
        borderStyle="round"
        borderColor={theme.ui.focus}
        flexDirection="column"
        padding={1}
        width="100%"
      >
        <Text bold color={theme.text.primary}>
          Add Account — Select Authentication Type
        </Text>
        <Box marginTop={1}>
          <RadioButtonSelect
            items={authTypeItems}
            onSelect={handleAuthTypeSelect}
          />
        </Box>
        <Box marginTop={1}>
          <Text color={theme.text.secondary}>(Press Esc to cancel)</Text>
        </Box>
      </Box>
    );
  }

  if (step === 'input-api-key') {
    return (
      <Box
        borderStyle="round"
        borderColor={theme.ui.focus}
        flexDirection="column"
        padding={1}
        width="100%"
      >
        <Text bold color={theme.text.primary}>
          Add Account — Enter API Key
        </Text>
        <Box marginTop={1}>
          <Text color={theme.text.secondary}>
            Get a key from{' '}
            <Text color={theme.text.link}>
              https://aistudio.google.com/app/apikey
            </Text>
          </Text>
        </Box>
        <Box marginTop={1}>
          <Box
            borderStyle="round"
            borderColor={theme.border.default}
            paddingX={1}
            flexGrow={1}
          >
            <TextInput
              buffer={apiKeyBuffer}
              onSubmit={handleApiKeySubmit}
              onCancel={onDone}
              placeholder="Paste your API key here"
            />
          </Box>
        </Box>
        <Box marginTop={1}>
          <Text color={theme.text.secondary}>
            (Press Enter to continue, Esc to cancel)
          </Text>
        </Box>
      </Box>
    );
  }

  if (step === 'input-label') {
    return (
      <Box
        borderStyle="round"
        borderColor={theme.ui.focus}
        flexDirection="column"
        padding={1}
        width="100%"
      >
        <Text bold color={theme.text.primary}>
          Add Account — Enter Label (optional)
        </Text>
        <Box marginTop={1}>
          <Text color={theme.text.secondary}>
            Give this account a name for easy identification (e.g.
            &quot;personal&quot;, &quot;work&quot;)
          </Text>
        </Box>
        <Box marginTop={1}>
          <Box
            borderStyle="round"
            borderColor={theme.border.default}
            paddingX={1}
            flexGrow={1}
          >
            <TextInput
              buffer={labelBuffer}
              onSubmit={(value) => void handleLabelSubmit(value)}
              onCancel={onDone}
              placeholder="Account label (press Enter to skip)"
            />
          </Box>
        </Box>
        <Box marginTop={1}>
          <Text color={theme.text.secondary}>
            (Press Enter to finish, Esc to cancel)
          </Text>
        </Box>
      </Box>
    );
  }

  // step === 'done'
  return (
    <Box
      borderStyle="round"
      borderColor={theme.ui.focus}
      flexDirection="column"
      padding={1}
      width="100%"
    >
      <Text color={theme.text.primary}>{resultMessage}</Text>
      <Box marginTop={1}>
        <Text color={theme.text.secondary}>
          (Press any key to close)
        </Text>
      </Box>
    </Box>
  );
}
