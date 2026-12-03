/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { AccessRule } from '../access_rules';

export const CONNECTOR_AGENT_SETTINGS_INDEX = '.kibana_connector_agent_settings';

export const MAX_USER_CONTEXT_LENGTH = 8_000;
export const MAX_MEMORY_LENGTH = 16_000;
export const MAX_PROPOSAL_REASON_LENGTH = 1_000;

/** `allow_all` leaves every URL of the connector open; `rules` allows only what a rule allows. */
export type AccessMode = 'allow_all' | 'rules';

export interface PendingUserContext {
  text: string;
  reason?: string;
  proposedAt: string;
}

/**
 * What the user lets an agent do with one connector instance, plus what the instance knows.
 * The user owns every field except `memory`, which the agent owns, and `pendingUserContext`,
 * which the agent proposes and the user resolves.
 */
export interface ConnectorAgentSettings {
  connectorId: string;
  /** Off: the agent may only use the connector's listed actions. On: it may also call the API directly. */
  directApiAccess: boolean;
  accessMode: AccessMode;
  /** Only read when `accessMode` is `rules`. */
  accessRules: AccessRule[];
  /** Lets the agent write memory and propose context. Does nothing for other callers. */
  learning: boolean;
  userContext: string;
  memory: string;
  memoryUpdatedAt?: string;
  pendingUserContext?: PendingUserContext;
  updatedAt?: string;
}

/** The fields a user sets. */
export type ConnectorAgentSettingsInput = Pick<
  ConnectorAgentSettings,
  'directApiAccess' | 'accessMode' | 'accessRules' | 'learning' | 'userContext'
>;

/**
 * What a connector without stored settings behaves like: the sandbox access that existed before
 * these settings, with nothing learned.
 */
export const getDefaultConnectorAgentSettings = (connectorId: string): ConnectorAgentSettings => ({
  connectorId,
  directApiAccess: true,
  accessMode: 'allow_all',
  accessRules: [],
  learning: false,
  userContext: '',
  memory: '',
});

export interface StoredConnectorAgentSettings extends ConnectorAgentSettings {
  spaceId: string;
  updatedBy?: string;
}

export interface StoredConnectorAgentSettingsVersion {
  settings: StoredConnectorAgentSettings;
  seqNo: number;
  primaryTerm: number;
}

/** Storage for the settings of one connector instance, keyed by space and connector id. */
export interface ConnectorAgentSettingsStorage {
  get(
    spaceId: string,
    connectorId: string
  ): Promise<StoredConnectorAgentSettingsVersion | undefined>;
  /**
   * Writes the settings only if nobody wrote them since `expected` was read (or, without
   * `expected`, only if none exist). Returns false on such a conflict.
   */
  put(
    settings: StoredConnectorAgentSettings,
    expected?: Pick<StoredConnectorAgentSettingsVersion, 'seqNo' | 'primaryTerm'>
  ): Promise<{ saved: boolean }>;
  remove(spaceId: string, connectorId: string): Promise<void>;
}
