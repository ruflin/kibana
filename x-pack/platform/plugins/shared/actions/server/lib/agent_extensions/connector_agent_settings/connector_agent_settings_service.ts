/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import { validateAccessRules } from '../access_rules';
import type {
  ConnectorAgentSettings,
  ConnectorAgentSettingsInput,
  ConnectorAgentSettingsStorage,
  StoredConnectorAgentSettings,
  StoredConnectorAgentSettingsVersion,
} from './types';
import {
  getDefaultConnectorAgentSettings,
  MAX_MEMORY_LENGTH,
  MAX_PROPOSAL_REASON_LENGTH,
  MAX_USER_CONTEXT_LENGTH,
} from './types';

const MAX_WRITE_ATTEMPTS = 3;

export interface ConnectorAgentSettingsService {
  /** The stored settings, or the defaults of a connector that has none. */
  get(spaceId: string, connectorId: string): Promise<ConnectorAgentSettings>;
  /** Sets what the user owns. Keeps memory and a pending proposal. */
  update(
    spaceId: string,
    connectorId: string,
    input: ConnectorAgentSettingsInput,
    updatedBy?: string
  ): Promise<ConnectorAgentSettings>;
  /** The agent replaces its memory. Only with learning on. */
  writeMemory(
    spaceId: string,
    connectorId: string,
    memory: string
  ): Promise<ConnectorAgentSettings>;
  /** The agent proposes new user context. Only with learning on. */
  proposeUserContext(
    spaceId: string,
    connectorId: string,
    proposal: { text: string; reason?: string }
  ): Promise<ConnectorAgentSettings>;
  /** The user applies or drops the pending proposal. */
  resolveUserContextProposal(
    spaceId: string,
    connectorId: string,
    decision: 'approve' | 'reject',
    updatedBy?: string
  ): Promise<ConnectorAgentSettings>;
  remove(spaceId: string, connectorId: string): Promise<void>;
}

const toPublic = ({ spaceId, updatedBy, ...settings }: StoredConnectorAgentSettings) => settings;

export const createConnectorAgentSettingsService = ({
  storage,
  now = () => new Date().toISOString(),
}: {
  storage: ConnectorAgentSettingsStorage;
  now?: () => string;
}): ConnectorAgentSettingsService => {
  /** Reads, changes and writes the settings again, starting over when someone wrote in between. */
  const modify = async (
    spaceId: string,
    connectorId: string,
    change: (current: StoredConnectorAgentSettings) => StoredConnectorAgentSettings
  ): Promise<ConnectorAgentSettings> => {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const existing: StoredConnectorAgentSettingsVersion | undefined = await storage.get(
        spaceId,
        connectorId
      );
      const current: StoredConnectorAgentSettings = existing?.settings ?? {
        ...getDefaultConnectorAgentSettings(connectorId),
        spaceId,
      };
      const next = { ...change(current), updatedAt: now() };
      const { saved } = await storage.put(
        next,
        existing && { seqNo: existing.seqNo, primaryTerm: existing.primaryTerm }
      );
      if (saved) {
        return toPublic(next);
      }
    }
    throw Boom.conflict(
      `The agent settings of connector "${connectorId}" keep changing, try again.`
    );
  };

  const assertLearning = (settings: StoredConnectorAgentSettings, what: string) => {
    if (!settings.learning) {
      throw Boom.conflict(
        `Learning is off for connector "${settings.connectorId}", so the agent cannot ${what}.`
      );
    }
  };

  const assertLength = (name: string, value: string, max: number) => {
    if (value.length > max) {
      throw Boom.badRequest(`${name} must be at most ${max} characters.`);
    }
  };

  return {
    get: async (spaceId, connectorId) => {
      const existing = await storage.get(spaceId, connectorId);
      return existing ? toPublic(existing.settings) : getDefaultConnectorAgentSettings(connectorId);
    },

    update: async (spaceId, connectorId, input, updatedBy) => {
      const rulesError = validateAccessRules(input.accessRules);
      if (rulesError) {
        throw Boom.badRequest(rulesError);
      }
      if (input.accessMode === 'rules' && input.directApiAccess) {
        if (!input.accessRules.some((rule) => rule.effect === 'allow')) {
          throw Boom.badRequest(
            'Access mode "rules" with direct API access needs at least one allow rule.'
          );
        }
      }
      assertLength('userContext', input.userContext, MAX_USER_CONTEXT_LENGTH);
      return modify(spaceId, connectorId, (current) => ({
        ...current,
        ...input,
        ...(updatedBy ? { updatedBy } : {}),
      }));
    },

    writeMemory: async (spaceId, connectorId, memory) => {
      assertLength('memory', memory, MAX_MEMORY_LENGTH);
      return modify(spaceId, connectorId, (current) => {
        assertLearning(current, 'write memory');
        return { ...current, memory, memoryUpdatedAt: now() };
      });
    },

    proposeUserContext: async (spaceId, connectorId, { text, reason }) => {
      assertLength('text', text, MAX_USER_CONTEXT_LENGTH);
      if (reason !== undefined) {
        assertLength('reason', reason, MAX_PROPOSAL_REASON_LENGTH);
      }
      return modify(spaceId, connectorId, (current) => {
        assertLearning(current, 'propose user context');
        return {
          ...current,
          pendingUserContext: { text, ...(reason ? { reason } : {}), proposedAt: now() },
        };
      });
    },

    resolveUserContextProposal: (spaceId, connectorId, decision, updatedBy) =>
      modify(spaceId, connectorId, (current) => {
        const { pendingUserContext, ...rest } = current;
        if (!pendingUserContext) {
          throw Boom.notFound(`Connector "${connectorId}" has no pending user context proposal.`);
        }
        return {
          ...rest,
          ...(decision === 'approve' ? { userContext: pendingUserContext.text } : {}),
          ...(updatedBy ? { updatedBy } : {}),
        };
      }),

    remove: (spaceId, connectorId) => storage.remove(spaceId, connectorId),
  };
};
