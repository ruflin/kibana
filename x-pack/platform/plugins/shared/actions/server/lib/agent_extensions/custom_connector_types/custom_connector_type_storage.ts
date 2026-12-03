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
import type {
  CustomConnectorTypeRecord,
  CustomConnectorTypeStatus,
  CustomConnectorTypeStorage,
} from './types';
import { CUSTOM_CONNECTOR_TYPE_INDEX } from './types';

// `yaml` is stored but not indexed, so it only lives in `_source`.
const storageSettings = {
  name: CUSTOM_CONNECTOR_TYPE_INDEX,
  schema: {
    properties: {
      connectorId: types.keyword({}),
      version: types.keyword({}),
      spaceId: types.keyword({}),
      yaml: types.text({ index: false }),
      status: types.keyword({}),
      proposedBy: types.keyword({}),
      proposedAt: types.date({}),
      decidedBy: types.keyword({}),
      decidedAt: types.date({}),
    },
  },
} satisfies IndexStorageSettings;

type RecordDocument = StorageDocumentOf<typeof storageSettings>;

// A cluster far beyond this many custom types is a sign of misuse, not of need.
const MAX_LISTED_RECORDS = 1_000;

const isStatus = (error: unknown, statusCode: number): boolean =>
  error instanceof errors.ResponseError && error.statusCode === statusCode;

// A keyword field is typed `string | string[]`, but this index never stores an array.
const toText = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value.join(',') : (value ?? '');

const toRecord = (source: Partial<RecordDocument>): CustomConnectorTypeRecord => ({
  connectorId: toText(source.connectorId),
  version: toText(source.version),
  spaceId: toText(source.spaceId),
  yaml: source.yaml ?? '',
  status: source.status as CustomConnectorTypeStatus,
  ...(source.proposedBy ? { proposedBy: toText(source.proposedBy) } : {}),
  proposedAt: String(source.proposedAt),
  ...(source.decidedBy ? { decidedBy: toText(source.decidedBy) } : {}),
  ...(source.decidedAt ? { decidedAt: String(source.decidedAt) } : {}),
});

export const createCustomConnectorTypeStorage = ({
  esClient,
  logger,
}: {
  esClient: ElasticsearchClient;
  logger: Logger;
}): CustomConnectorTypeStorage => {
  const client = new StorageIndexAdapter<typeof storageSettings, RecordDocument>(
    esClient,
    logger,
    storageSettings
  ).getClient();

  const search = async (
    query: Record<string, unknown>,
    sort: 'asc' | 'desc' = 'desc'
  ): Promise<CustomConnectorTypeRecord[]> => {
    try {
      const response = await esClient.search<Partial<RecordDocument>>({
        index: CUSTOM_CONNECTOR_TYPE_INDEX,
        size: MAX_LISTED_RECORDS,
        query,
        sort: [{ proposedAt: { order: sort } }],
      });
      return response.hits.hits.flatMap((hit) => (hit._source ? [toRecord(hit._source)] : []));
    } catch (error) {
      // Nothing was proposed yet, so the index does not exist.
      if (isStatus(error, 404)) {
        return [];
      }
      throw error;
    }
  };

  return {
    get: async (connectorId) => {
      try {
        const { found, _source, _seq_no, _primary_term } = await esClient.get<
          Partial<RecordDocument>
        >({ index: CUSTOM_CONNECTOR_TYPE_INDEX, id: connectorId });
        if (!found || !_source || _seq_no === undefined || _primary_term === undefined) {
          return undefined;
        }
        return { record: toRecord(_source), seqNo: _seq_no, primaryTerm: _primary_term };
      } catch (error) {
        if (isStatus(error, 404)) {
          return undefined;
        }
        throw error;
      }
    },

    put: async (record, expected) => {
      try {
        await client.index({
          id: record.connectorId,
          document: record,
          // The next list must show the proposal the user just made.
          refresh: 'wait_for',
          ...(expected
            ? { if_seq_no: expected.seqNo, if_primary_term: expected.primaryTerm }
            : { op_type: 'create' }),
        });
        return { saved: true };
      } catch (error) {
        if (isStatus(error, 409)) {
          return { saved: false };
        }
        throw error;
      }
    },

    list: ({ spaceId, status }) =>
      search({
        bool: {
          filter: [{ term: { spaceId } }, ...(status ? [{ term: { status } }] : [])],
        },
      }),

    listApproved: () => search({ term: { status: 'approved' } }, 'asc'),
  };
};
