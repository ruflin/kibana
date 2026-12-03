/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

export const CUSTOM_CONNECTOR_TYPE_INDEX = '.kibana_custom_connector_types';

export type CustomConnectorTypeStatus = 'pending' | 'approved' | 'rejected';

/**
 * A connector type a user or an agent drafted. One record per type id: once approved, the record
 * never changes, because the registry keeps one spec and one executor per id.
 */
export interface CustomConnectorTypeRecord {
  connectorId: string;
  version: string;
  /** The only space that can list the type and create connectors of it. */
  spaceId: string;
  yaml: string;
  status: CustomConnectorTypeStatus;
  proposedBy?: string;
  proposedAt: string;
  decidedBy?: string;
  decidedAt?: string;
}

export interface CustomConnectorTypeRecordVersion {
  record: CustomConnectorTypeRecord;
  seqNo: number;
  primaryTerm: number;
}

export interface CustomConnectorTypeStorage {
  get(connectorId: string): Promise<CustomConnectorTypeRecordVersion | undefined>;
  /**
   * Writes the record only if nobody wrote it since `expected` was read (or, without `expected`,
   * only if none exists). Returns false on such a conflict.
   */
  put(
    record: CustomConnectorTypeRecord,
    expected?: Pick<CustomConnectorTypeRecordVersion, 'seqNo' | 'primaryTerm'>
  ): Promise<{ saved: boolean }>;
  /** The records of one space, newest proposal first, optionally of one status. */
  list(options: {
    spaceId: string;
    status?: CustomConnectorTypeStatus;
  }): Promise<CustomConnectorTypeRecord[]>;
  /** Every approved record of every space, for registering the types. */
  listApproved(): Promise<CustomConnectorTypeRecord[]>;
}

/** The registry operations the service needs, so tests do not need a full registry. */
export interface CustomConnectorTypeRegistry {
  has(actionTypeId: string): boolean;
  register(actionType: unknown): void;
  setSpaceScope(actionTypeId: string, spaceId: string): void;
}
