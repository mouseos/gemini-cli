/**
 * @license
 * Copyright 2025 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type React from 'react';
import { useState, useEffect, useCallback } from 'react';
import { Box, Text } from 'ink';
import { theme } from '../semantic-colors.js';
import { RadioButtonSelect } from '../components/shared/RadioButtonSelect.js';
import { type Config } from '@mouseos/gemini-cli-plus-core';
import { useKeypress } from '../hooks/useKeypress.js';

interface RemoveAccountDialogProps {
  config: Config;
  onDone: () => void;
}

export function RemoveAccountDialog({
  config,
  onDone,
}: RemoveAccountDialogProps): React.JSX.Element {
  const [items, setItems] = useState<
    Array<{ label: string; value: string; key: string }>
  >([]);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const am = config.getAccountManager?.();
    if (!am) {
      setMessage('Multi-account is not initialized.');
      setLoading(false);
      return;
    }

    void am.resolveAllIdentities().then((accounts) => {
      if (accounts.length === 0) {
        setMessage('No accounts registered.');
        setLoading(false);
        return;
      }

      const authTypeLabel = (t: string) => {
        switch (t) {
          case 'oauth-personal':
            return 'Google';
          case 'gemini-api-key':
            return 'API Key';
          case 'vertex-ai':
            return 'Vertex AI';
          default:
            return t;
        }
      };

      const activeId = am.getActiveAccountId();
      setItems(
        accounts.map((a) => {
          const active = a.id === activeId ? ' [active]' : '';
          return {
            label: `${a.displayId} (${authTypeLabel(a.authType)})${active}`,
            value: a.id,
            key: a.id,
          };
        }),
      );
      setLoading(false);
    });
  }, [config]);

  const handleSelect = useCallback(
    async (value: string) => {
      const am = config.getAccountManager?.();
      if (!am) return;

      const account = am.getAccount(value);
      const removed = await am.removeAccount(value);
      if (removed) {
        setMessage(
          `Removed: ${account?.email || account?.label || value}`,
        );
      } else {
        setMessage(`Failed to remove account ${value}.`);
      }

      // Auto-close after showing message
      setTimeout(onDone, 1500);
    },
    [config, onDone],
  );

  useKeypress(
    (key) => {
      if (key.name === 'escape') {
        onDone();
        return true;
      }
      return false;
    },
    { isActive: !message },
  );

  if (message) {
    return (
      <Box
        borderStyle="round"
        borderColor={theme.ui.focus}
        flexDirection="column"
        padding={1}
        width="100%"
      >
        <Text color={theme.text.primary}>{message}</Text>
      </Box>
    );
  }

  if (loading) {
    return (
      <Box
        borderStyle="round"
        borderColor={theme.ui.focus}
        flexDirection="column"
        padding={1}
        width="100%"
      >
        <Text color={theme.text.secondary}>Loading accounts...</Text>
      </Box>
    );
  }

  return (
    <Box
      borderStyle="round"
      borderColor={theme.ui.focus}
      flexDirection="column"
      padding={1}
      width="100%"
    >
      <Text bold color={theme.text.primary}>
        Remove Account — Select account to remove
      </Text>
      <Box marginTop={1}>
        <RadioButtonSelect
          items={items}
          onSelect={(value) => void handleSelect(value)}
        />
      </Box>
      <Box marginTop={1}>
        <Text color={theme.text.secondary}>
          (Use arrow keys to select, Enter to remove, Esc to cancel)
        </Text>
      </Box>
    </Box>
  );
}
