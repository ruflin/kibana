/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { errors } from '@elastic/elasticsearch';
import type { ElasticsearchClient, Logger } from '@kbn/core/server';
import type { IndexStorageSettings, StorageDocumentOf } from '@kbn/storage-adapter';
import { StorageIndexAdapter, types } from '@kbn/storage-adapter';
import type { AccessRule } from '../access_rules';
import type {
  AccessMode,
  ConnectorAgentSettingsStorage,
  PendingUserContext,
  StoredConnectorAgentSettings,
} from './types';
import { CONNECTOR_AGENT_SETTINGS_INDEX } from './types';

// Only the ids are indexed. Rules and the pending proposal are stored as JSON text in `_source`.
const storageSettings = {
  name: CONNECTOR_AGENT_SETTINGS_INDEX,
  schema: {
    properties: {
      spaceId: types.keyword({}),
      connectorId: types.keyword({}),
      directApiAccess: types.boolean({}),
      accessMode: types.keyword({}),
      accessRulesJson: types.text({ index: false }),
      learning: types.boolean({}),
      userContext: types.text({ index: false }),
      memory: types.text({ index: false }),
      memoryUpdatedAt: types.date({}),
      pendingUserContextJson: types.text({ index: false }),
      updatedAt: types.date({}),
      updatedBy: types.keyword({}),
    },
  },
} satisfies IndexStorageSettings;

type SettingsDocument = StorageDocumentOf<typeof storageSettings>;

const getDocId = (spaceId: string, connectorId: string): string => `${spaceId}:${connectorId}`;

const isNotFound = (error: unknown): boolean =>
  error instanceof errors.ResponseError && error.statusCode === 404;

const parseJson = <T>(value: string | undefined, fallback: T): T => {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const toDocument = (settings: StoredConnectorAgentSettings): Omit<SettingsDocument, '_id'> => ({
  spaceId: settings.spaceId,
  connectorId: settings.connectorId,
  directApiAccess: settings.directApiAccess,
  accessMode: settings.accessMode,
  accessRulesJson: JSON.stringify(settings.accessRules),
  learning: settings.learning,
  userContext: settings.userContext,
  memory: settings.memory,
  ...(settings.memoryUpdatedAt ? { memoryUpdatedAt: settings.memoryUpdatedAt } : {}),
  ...(settings.pendingUserContext
    ? { pendingUserContextJson: JSON.stringify(settings.pendingUserContext) }
    : {}),
  ...(settings.updatedAt ? { updatedAt: settings.updatedAt } : {}),
  ...(settings.updatedBy ? { updatedBy: settings.updatedBy } : {}),
});

const isConflict = (error: unknown): boolean =>
  error instanceof errors.ResponseError && error.statusCode === 409;

// A keyword field is typed `string | string[]`, but this index never stores an array.
const toText = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value.join(',') : (value ?? '');

const fromSource = (source: Partial<SettingsDocument>): StoredConnectorAgentSettings => ({
  spaceId: toText(source.spaceId),
  connectorId: toText(source.connectorId),
  directApiAccess: source.directApiAccess === true,
  accessMode: (source.accessMode === 'rules' ? 'rules' : 'allow_all') as AccessMode,
  accessRules: parseJson<AccessRule[]>(source.accessRulesJson, []),
  learning: source.learning === true,
  userContext: source.userContext ?? '',
  memory: source.memory ?? '',
  ...(source.memoryUpdatedAt ? { memoryUpdatedAt: String(source.memoryUpdatedAt) } : {}),
  ...(source.pendingUserContextJson
    ? {
        pendingUserContext: parseJson<PendingUserContext | undefined>(
          source.pendingUserContextJson,
          undefined
        ),
      }
    : {}),
  ...(source.updatedAt ? { updatedAt: String(source.updatedAt) } : {}),
  ...(source.updatedBy ? { updatedBy: toText(source.updatedBy) } : {}),
});

export const createConnectorAgentSettingsStorage = ({
  esClient,
  logger,
}: {
  esClient: ElasticsearchClient;
  logger: Logger;
}): ConnectorAgentSettingsStorage => {
  const client = new StorageIndexAdapter<typeof storageSettings, SettingsDocument>(
    esClient,
    logger,
    storageSettings
  ).getClient();

  return {
    // Reads use the realtime get on the alias, so a write is visible to the next read.
    get: async (spaceId, connectorId) => {
      try {
        const { found, _source, _seq_no, _primary_term } = await esClient.get<
          Partial<SettingsDocument>
        >({
          index: CONNECTOR_AGENT_SETTINGS_INDEX,
          id: getDocId(spaceId, connectorId),
        });
        if (!found || !_source || _seq_no === undefined || _primary_term === undefined) {
          return undefined;
        }
        return { settings: fromSource(_source), seqNo: _seq_no, primaryTerm: _primary_term };
      } catch (error) {
        if (isNotFound(error)) {
          return undefined;
        }
        throw error;
      }
    },

    put: async (settings, expected) => {
      try {
        await client.index({
          id: getDocId(settings.spaceId, settings.connectorId),
          document: toDocument(settings),
          refresh: false,
          ...(expected
            ? { if_seq_no: expected.seqNo, if_primary_term: expected.primaryTerm }
            : { op_type: 'create' }),
        });
        return { saved: true };
      } catch (error) {
        if (isConflict(error)) {
          return { saved: false };
        }
        throw error;
      }
    },

    remove: async (spaceId, connectorId) => {
      try {
        await esClient.delete({
          index: CONNECTOR_AGENT_SETTINGS_INDEX,
          id: getDocId(spaceId, connectorId),
        });
      } catch (error) {
        if (!isNotFound(error)) {
          throw error;
        }
      }
    },
  };
};
