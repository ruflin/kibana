/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { AccessRule } from '../../../../lib/agent_extensions';

export interface GetSandboxCredentialsOptions {
  id: string;
}

export interface ResolvedSandboxCredentials {
  connectorId: string;
  actionTypeId: string;
  config: Record<string, unknown>;
  headers: Record<string, string>;
  /** Hosts the headers may be sent to; never empty. */
  hosts: string[];
  /**
   * The access rules the user set for direct API access, when there are any. The hosts are
   * already narrowed by them; the caller has to enforce the paths and methods.
   */
  accessRules?: AccessRule[];
}
