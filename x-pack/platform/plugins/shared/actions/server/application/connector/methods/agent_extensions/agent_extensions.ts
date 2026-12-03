/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import type { ActionsClientContext } from '../../../../actions_client';
import type {
  AgentExtensions,
  ConnectorAgentSettings,
  ConnectorAgentSettingsInput,
  CustomConnectorDraftCheck,
  CustomConnectorTypeRecord,
  CustomConnectorTypeStatus,
} from '../../../../lib/agent_extensions';
import { getContextSpaceId } from '../../../../lib/agent_extensions';
import { ConnectorAuditAction, connectorAuditEvent } from '../../../../lib/audit_events';
import { get } from '../get';

type AuditKind = 'connector' | 'connector_type';

const requireAgentExtensions = (context: ActionsClientContext): AgentExtensions => {
  if (!context.agentExtensions) {
    throw Boom.notFound('Agent extensions for connectors are not enabled.');
  }
  return context.agentExtensions;
};

/** Checks the privilege, and audits a failure and a success under the given action. */
const authorize = async (
  context: ActionsClientContext,
  {
    operation,
    action,
    id,
    kind,
  }: { operation: string; action: ConnectorAuditAction; id?: string; kind: AuditKind }
) => {
  const savedObject = id
    ? { type: kind === 'connector' ? 'action' : 'connector_type', id }
    : undefined;
  try {
    await context.authorization.ensureAuthorized({ operation });
  } catch (error) {
    context.auditLogger?.log(connectorAuditEvent({ action, savedObject, error }));
    throw error;
  }
};

const audit = (context: ActionsClientContext, action: ConnectorAuditAction, id: string) =>
  context.auditLogger?.log(
    connectorAuditEvent({ action, savedObject: { type: 'connector_type', id } })
  );

/** Reads the connector, which also checks that it exists in this space and that the user may see it. */
const ensureConnectorVisible = async (context: ActionsClientContext, id: string) => {
  await get({ context, id });
};

const getUserName = async (context: ActionsClientContext): Promise<string | undefined> =>
  context.securityService?.authc.getCurrentUser(context.request)?.username;

// Connector agent settings

export async function getConnectorAgentSettings(
  context: ActionsClientContext,
  id: string
): Promise<ConnectorAgentSettings> {
  const { settings } = requireAgentExtensions(context);
  await ensureConnectorVisible(context, id);
  return settings.get(getContextSpaceId(context), id);
}

export async function updateConnectorAgentSettings(
  context: ActionsClientContext,
  id: string,
  input: ConnectorAgentSettingsInput
): Promise<ConnectorAgentSettings> {
  const { settings } = requireAgentExtensions(context);
  await authorize(context, {
    operation: 'update',
    action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
    id,
    kind: 'connector',
  });
  await ensureConnectorVisible(context, id);
  const updated = await settings.update(
    getContextSpaceId(context),
    id,
    input,
    await getUserName(context)
  );
  context.auditLogger?.log(
    connectorAuditEvent({
      action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
      savedObject: { type: 'action', id },
    })
  );
  return updated;
}

/** The agent writes what it learned. Learning has to be on. */
export async function writeConnectorMemory(
  context: ActionsClientContext,
  id: string,
  memory: string
): Promise<ConnectorAgentSettings> {
  const { settings } = requireAgentExtensions(context);
  await authorize(context, {
    operation: 'execute',
    action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
    id,
    kind: 'connector',
  });
  await ensureConnectorVisible(context, id);
  return settings.writeMemory(getContextSpaceId(context), id, memory);
}

/** The agent proposes user context. It only applies once a user approves it. */
export async function proposeConnectorUserContext(
  context: ActionsClientContext,
  id: string,
  proposal: { text: string; reason?: string }
): Promise<ConnectorAgentSettings> {
  const { settings } = requireAgentExtensions(context);
  await authorize(context, {
    operation: 'execute',
    action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
    id,
    kind: 'connector',
  });
  await ensureConnectorVisible(context, id);
  return settings.proposeUserContext(getContextSpaceId(context), id, proposal);
}

export async function resolveConnectorUserContextProposal(
  context: ActionsClientContext,
  id: string,
  decision: 'approve' | 'reject'
): Promise<ConnectorAgentSettings> {
  const { settings } = requireAgentExtensions(context);
  await authorize(context, {
    operation: 'update',
    action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
    id,
    kind: 'connector',
  });
  await ensureConnectorVisible(context, id);
  return settings.resolveUserContextProposal(
    getContextSpaceId(context),
    id,
    decision,
    await getUserName(context)
  );
}

// Custom connector types

export function validateCustomConnectorType(
  context: ActionsClientContext,
  yaml: string
): CustomConnectorDraftCheck {
  return requireAgentExtensions(context).customTypes.validate(yaml);
}

export async function proposeCustomConnectorType(
  context: ActionsClientContext,
  yaml: string
): Promise<CustomConnectorTypeRecord> {
  const { customTypes } = requireAgentExtensions(context);
  await authorize(context, {
    operation: 'create',
    action: ConnectorAuditAction.PROPOSE_CUSTOM_TYPE,
    kind: 'connector_type',
  });
  const record = await customTypes.propose({
    spaceId: getContextSpaceId(context),
    yaml,
    proposedBy: await getUserName(context),
  });
  audit(context, ConnectorAuditAction.PROPOSE_CUSTOM_TYPE, record.connectorId);
  return record;
}

export async function listCustomConnectorTypes(
  context: ActionsClientContext,
  status?: CustomConnectorTypeStatus
): Promise<CustomConnectorTypeRecord[]> {
  const { customTypes } = requireAgentExtensions(context);
  await context.authorization.ensureAuthorized({ operation: 'get' });
  return customTypes.list({ spaceId: getContextSpaceId(context), status });
}

/** Turns a proposal into a connector type. Only a user does this, never the tool an agent calls. */
export async function decideCustomConnectorType(
  context: ActionsClientContext,
  connectorId: string,
  decision: 'approve' | 'reject'
): Promise<CustomConnectorTypeRecord> {
  const { customTypes } = requireAgentExtensions(context);
  const action =
    decision === 'approve'
      ? ConnectorAuditAction.APPROVE_CUSTOM_TYPE
      : ConnectorAuditAction.REJECT_CUSTOM_TYPE;
  await authorize(context, {
    operation: 'create',
    action,
    id: connectorId,
    kind: 'connector_type',
  });
  const options = {
    spaceId: getContextSpaceId(context),
    connectorId,
    decidedBy: await getUserName(context),
  };
  const record =
    decision === 'approve' ? await customTypes.approve(options) : await customTypes.reject(options);
  audit(context, action, connectorId);
  return record;
}
