/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import type { Logger } from '@kbn/core/server';
import { ensureSufficientLicense } from '../../ensure_sufficient_license';
import type { CatalogActionType } from '../../connector_catalog/types';
import type {
  CustomConnectorTypeRecord,
  CustomConnectorTypeRegistry,
  CustomConnectorTypeStatus,
  CustomConnectorTypeStorage,
} from './types';
import type { CustomConnectorDraftSummary } from './validate_custom_connector_draft';
import { validateCustomConnectorDraft } from './validate_custom_connector_draft';

export type CustomConnectorDraftCheck =
  | { valid: true; summary: CustomConnectorDraftSummary }
  | { valid: false; errors: string[] };

export interface CustomConnectorTypeService {
  /** Checks a draft without storing it. */
  validate(yaml: string): CustomConnectorDraftCheck;
  /** Stores a valid draft as pending. A user has to approve it before it becomes a connector type. */
  propose(options: {
    spaceId: string;
    yaml: string;
    proposedBy?: string;
  }): Promise<CustomConnectorTypeRecord>;
  list(options: {
    spaceId: string;
    status?: CustomConnectorTypeStatus;
  }): Promise<CustomConnectorTypeRecord[]>;
  /** Registers the type on this node at once and, through the sync, on the others. */
  approve(options: {
    spaceId: string;
    connectorId: string;
    decidedBy?: string;
  }): Promise<CustomConnectorTypeRecord>;
  reject(options: {
    spaceId: string;
    connectorId: string;
    decidedBy?: string;
  }): Promise<CustomConnectorTypeRecord>;
  /** Registers approved types this node does not know yet. Returns how many it registered. */
  registerApproved(): Promise<number>;
}

const MAX_WRITE_ATTEMPTS = 3;

export const createCustomConnectorTypeService = ({
  storage,
  registry,
  buildType,
  logger,
  now = () => new Date().toISOString(),
}: {
  storage: CustomConnectorTypeStorage;
  registry: CustomConnectorTypeRegistry;
  buildType: (record: CustomConnectorTypeRecord) => CatalogActionType;
  logger: Logger;
  now?: () => string;
}): CustomConnectorTypeService => {
  /** Builds the type of a record the way registering it will, so a failure shows before approval. */
  const buildCheckedType = (record: CustomConnectorTypeRecord): CatalogActionType => {
    const validation = validateCustomConnectorDraft(record.yaml);
    if (!validation.valid) {
      throw Boom.badRequest(validation.errors.join('\n'));
    }
    try {
      const actionType = buildType(record);
      ensureSufficientLicense(actionType);
      return actionType;
    } catch (error) {
      throw Boom.badRequest(
        `The connector type cannot be built: ${error instanceof Error ? error.message : error}`
      );
    }
  };

  const registerType = (
    record: CustomConnectorTypeRecord,
    actionType: CatalogActionType
  ): boolean => {
    if (registry.has(record.connectorId)) {
      return false;
    }
    registry.register(actionType);
    registry.setSpaceScope(record.connectorId, record.spaceId);
    return true;
  };

  /** The record of this space, or a not found that does not tell whether another space has it. */
  const getOwnRecord = async (spaceId: string, connectorId: string) => {
    const existing = await storage.get(connectorId);
    if (!existing || existing.record.spaceId !== spaceId) {
      throw Boom.notFound(`Custom connector type "${connectorId}" was not found.`);
    }
    return existing;
  };

  const decide = async (
    {
      spaceId,
      connectorId,
      decidedBy,
    }: { spaceId: string; connectorId: string; decidedBy?: string },
    status: 'approved' | 'rejected'
  ): Promise<CustomConnectorTypeRecord> => {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const { record, seqNo, primaryTerm } = await getOwnRecord(spaceId, connectorId);
      if (record.status !== 'pending') {
        throw Boom.conflict(
          `Custom connector type "${connectorId}" is ${record.status}, only a pending one can be decided.`
        );
      }
      const actionType = status === 'approved' ? buildCheckedType(record) : undefined;
      const decided: CustomConnectorTypeRecord = {
        ...record,
        status,
        ...(decidedBy ? { decidedBy } : {}),
        decidedAt: now(),
      };
      const { saved } = await storage.put(decided, { seqNo, primaryTerm });
      if (saved) {
        if (actionType) {
          registerType(decided, actionType);
        }
        return decided;
      }
    }
    throw Boom.conflict(`Custom connector type "${connectorId}" keeps changing, try again.`);
  };

  return {
    validate: (yaml) => {
      const validation = validateCustomConnectorDraft(yaml);
      return validation.valid
        ? { valid: true, summary: validation.summary }
        : { valid: false, errors: validation.errors };
    },

    propose: async ({ spaceId, yaml, proposedBy }) => {
      const validation = validateCustomConnectorDraft(yaml);
      if (!validation.valid) {
        throw Boom.badRequest(validation.errors.join('\n'));
      }
      const { id, version } = validation.summary;

      const existing = await storage.get(id);
      if (existing && existing.record.spaceId !== spaceId) {
        // Does not say that another space owns the id.
        throw Boom.conflict(`Connector type "${id}" is not available, choose another id.`);
      }
      if (existing?.record.status === 'approved') {
        throw Boom.conflict(
          `Custom connector type "${id}" is approved and cannot change. Propose the new definition under a new id.`
        );
      }
      if (!existing && registry.has(id)) {
        throw Boom.conflict(`Connector type "${id}" is not available, choose another id.`);
      }

      const record: CustomConnectorTypeRecord = {
        connectorId: id,
        version,
        spaceId,
        yaml,
        status: 'pending',
        ...(proposedBy ? { proposedBy } : {}),
        proposedAt: now(),
      };
      const { saved } = await storage.put(
        record,
        existing && { seqNo: existing.seqNo, primaryTerm: existing.primaryTerm }
      );
      if (!saved) {
        throw Boom.conflict(
          `Custom connector type "${id}" was changed at the same time, try again.`
        );
      }
      return record;
    },

    list: (options) => storage.list(options),

    approve: (options) => decide(options, 'approved'),

    reject: (options) => decide(options, 'rejected'),

    registerApproved: async () => {
      const approved = await storage.listApproved();
      let registered = 0;
      for (const record of approved) {
        if (registry.has(record.connectorId)) {
          continue;
        }
        try {
          if (registerType(record, buildCheckedType(record))) {
            registered++;
          }
        } catch (error) {
          logger.warn(
            `Skipping approved custom connector type "${record.connectorId}": ${
              error instanceof Error ? error.message : error
            }`
          );
        }
      }
      return registered;
    },
  };
};
