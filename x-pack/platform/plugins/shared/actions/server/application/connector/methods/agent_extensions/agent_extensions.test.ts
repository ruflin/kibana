/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import { asSpaceId } from '@kbn/core-spaces-common';
import { loggerMock } from '@kbn/logging-mocks';
import { auditLoggerMock } from '@kbn/security-plugin/server/audit/mocks';
import { httpServerMock } from '@kbn/core/server/mocks';
import type { ActionsClientContext } from '../../../../actions_client';
import { actionsAuthorizationMock } from '../../../../authorization/actions_authorization.mock';
import { ConnectorAuditAction } from '../../../../lib/audit_events';
import {
  decideCustomConnectorType,
  getConnectorAgentSettings,
  listCustomConnectorTypes,
  proposeConnectorUserContext,
  proposeCustomConnectorType,
  resolveConnectorUserContextProposal,
  updateConnectorAgentSettings,
  validateCustomConnectorType,
  writeConnectorMemory,
} from './agent_extensions';
import { get } from '../get';

jest.mock('../get', () => ({ get: jest.fn() }));

const settingsInput = {
  directApiAccess: true,
  accessMode: 'allow_all' as const,
  accessRules: [],
  learning: true,
  userContext: '',
};

const createSettingsService = () => ({
  get: jest.fn().mockResolvedValue({ connectorId: 'c1' }),
  update: jest.fn().mockResolvedValue({ connectorId: 'c1' }),
  writeMemory: jest.fn().mockResolvedValue({ connectorId: 'c1' }),
  proposeUserContext: jest.fn().mockResolvedValue({ connectorId: 'c1' }),
  resolveUserContextProposal: jest.fn().mockResolvedValue({ connectorId: 'c1' }),
  remove: jest.fn(),
});

const createCustomTypesService = () => ({
  validate: jest.fn().mockReturnValue({ valid: true }),
  propose: jest.fn().mockResolvedValue({ connectorId: '.custom-deploy', status: 'pending' }),
  list: jest.fn().mockResolvedValue([]),
  approve: jest.fn().mockResolvedValue({ connectorId: '.custom-deploy', status: 'approved' }),
  reject: jest.fn().mockResolvedValue({ connectorId: '.custom-deploy', status: 'rejected' }),
  registerApproved: jest.fn(),
});

describe('agent extensions of the actions client', () => {
  const authorization = actionsAuthorizationMock.create();
  const auditLogger = auditLoggerMock.create();
  const getCurrentUser = jest.fn();
  let settings: ReturnType<typeof createSettingsService>;
  let customTypes: ReturnType<typeof createCustomTypesService>;

  const createContext = (overrides: Partial<ActionsClientContext> = {}): ActionsClientContext =>
    ({
      logger: loggerMock.create(),
      authorization,
      auditLogger,
      request: httpServerMock.createKibanaRequest(),
      spaceId: asSpaceId('space-a'),
      securityService: { authc: { getCurrentUser } },
      agentExtensions: { settings, customTypes },
      ...overrides,
    }) as unknown as ActionsClientContext;

  beforeEach(() => {
    jest.resetAllMocks();
    settings = createSettingsService();
    customTypes = createCustomTypesService();
    authorization.ensureAuthorized.mockResolvedValue(undefined);
    getCurrentUser.mockReturnValue({ username: 'jane' });
    (get as jest.Mock).mockResolvedValue({});
  });

  describe('when the agent extensions are not enabled', () => {
    it.each([
      [
        'getConnectorAgentSettings',
        (ctx: ActionsClientContext) => getConnectorAgentSettings(ctx, 'c1'),
      ],
      [
        'updateConnectorAgentSettings',
        (ctx: ActionsClientContext) => updateConnectorAgentSettings(ctx, 'c1', settingsInput),
      ],
      ['writeConnectorMemory', (ctx: ActionsClientContext) => writeConnectorMemory(ctx, 'c1', 'm')],
      [
        'proposeConnectorUserContext',
        (ctx: ActionsClientContext) => proposeConnectorUserContext(ctx, 'c1', { text: 't' }),
      ],
      [
        'resolveConnectorUserContextProposal',
        (ctx: ActionsClientContext) => resolveConnectorUserContextProposal(ctx, 'c1', 'approve'),
      ],
      [
        'proposeCustomConnectorType',
        (ctx: ActionsClientContext) => proposeCustomConnectorType(ctx, 'y'),
      ],
      ['listCustomConnectorTypes', (ctx: ActionsClientContext) => listCustomConnectorTypes(ctx)],
      [
        'decideCustomConnectorType',
        (ctx: ActionsClientContext) => decideCustomConnectorType(ctx, '.custom-x', 'approve'),
      ],
    ])('%s answers not found', async (_name, call) => {
      await expect(call(createContext({ agentExtensions: undefined }))).rejects.toMatchObject({
        output: { statusCode: 404 },
      });
    });

    it('validateCustomConnectorType answers not found', () => {
      expect(() =>
        validateCustomConnectorType(createContext({ agentExtensions: undefined }), 'y')
      ).toThrow('not enabled');
    });
  });

  describe('settings', () => {
    it('reads them in the space of the client after checking the connector is visible', async () => {
      await getConnectorAgentSettings(createContext(), 'c1');

      expect(get).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }));
      expect(settings.get).toHaveBeenCalledWith('space-a', 'c1');
    });

    it('does not read the settings of a connector the user cannot see', async () => {
      (get as jest.Mock).mockRejectedValue(Boom.notFound('connector'));

      await expect(getConnectorAgentSettings(createContext(), 'c1')).rejects.toThrow('connector');
      expect(settings.get).not.toHaveBeenCalled();
    });

    it('lets the user update them with the update privilege, and records who and that it happened', async () => {
      await updateConnectorAgentSettings(createContext(), 'c1', settingsInput);

      expect(authorization.ensureAuthorized).toHaveBeenCalledWith({ operation: 'update' });
      expect(settings.update).toHaveBeenCalledWith('space-a', 'c1', settingsInput, 'jane');
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            action: ConnectorAuditAction.UPDATE_AGENT_SETTINGS,
            outcome: 'success',
          }),
        })
      );
    });

    it('audits a refused update and does not touch the settings', async () => {
      authorization.ensureAuthorized.mockRejectedValue(Boom.forbidden('no'));

      await expect(
        updateConnectorAgentSettings(createContext(), 'c1', settingsInput)
      ).rejects.toThrow('no');

      expect(settings.update).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ outcome: 'failure' }),
        })
      );
    });

    it('lets the agent write memory and propose context with the execute privilege', async () => {
      await writeConnectorMemory(createContext(), 'c1', 'learned');
      await proposeConnectorUserContext(createContext(), 'c1', { text: 'proposed', reason: 'r' });

      expect(authorization.ensureAuthorized).toHaveBeenCalledTimes(2);
      expect(authorization.ensureAuthorized).toHaveBeenNthCalledWith(1, { operation: 'execute' });
      expect(authorization.ensureAuthorized).toHaveBeenNthCalledWith(2, { operation: 'execute' });
      expect(settings.writeMemory).toHaveBeenCalledWith('space-a', 'c1', 'learned');
      expect(settings.proposeUserContext).toHaveBeenCalledWith('space-a', 'c1', {
        text: 'proposed',
        reason: 'r',
      });
    });

    it('needs the update privilege, not only execute, to resolve a proposal', async () => {
      await resolveConnectorUserContextProposal(createContext(), 'c1', 'approve');

      expect(authorization.ensureAuthorized).toHaveBeenCalledWith({ operation: 'update' });
      expect(settings.resolveUserContextProposal).toHaveBeenCalledWith(
        'space-a',
        'c1',
        'approve',
        'jane'
      );
    });

    it('uses the space of the request when the client has none', async () => {
      const spaces = { getSpaceId: jest.fn().mockReturnValue('from-request') };

      await getConnectorAgentSettings(
        createContext({ spaceId: undefined, spaces: spaces as never }),
        'c1'
      );

      expect(settings.get).toHaveBeenCalledWith('from-request', 'c1');
    });

    it('uses the default space when there is no space information at all', async () => {
      await getConnectorAgentSettings(createContext({ spaceId: undefined }), 'c1');

      expect(settings.get).toHaveBeenCalledWith('default', 'c1');
    });

    it('works without a known user', async () => {
      getCurrentUser.mockReturnValue(null);

      await updateConnectorAgentSettings(createContext(), 'c1', settingsInput);

      expect(settings.update).toHaveBeenCalledWith('space-a', 'c1', settingsInput, undefined);
    });
  });

  describe('custom connector types', () => {
    it('validates without any privilege check or audit, since nothing is stored', () => {
      validateCustomConnectorType(createContext(), 'y');

      expect(customTypes.validate).toHaveBeenCalledWith('y');
      expect(authorization.ensureAuthorized).not.toHaveBeenCalled();
      expect(auditLogger.log).not.toHaveBeenCalled();
    });

    it('proposes in the space of the client, as the current user, and audits it', async () => {
      await proposeCustomConnectorType(createContext(), 'y');

      expect(authorization.ensureAuthorized).toHaveBeenCalledWith({ operation: 'create' });
      expect(customTypes.propose).toHaveBeenCalledWith({
        spaceId: 'space-a',
        yaml: 'y',
        proposedBy: 'jane',
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ action: ConnectorAuditAction.PROPOSE_CUSTOM_TYPE }),
          kibana: { saved_object: { type: 'connector_type', id: '.custom-deploy' } },
        })
      );
    });

    it('does not store a proposal of a user without the create privilege', async () => {
      authorization.ensureAuthorized.mockRejectedValue(Boom.forbidden('no'));

      await expect(proposeCustomConnectorType(createContext(), 'y')).rejects.toThrow('no');

      expect(customTypes.propose).not.toHaveBeenCalled();
    });

    it('lists the types of the space with the read privilege', async () => {
      await listCustomConnectorTypes(createContext(), 'pending');

      expect(authorization.ensureAuthorized).toHaveBeenCalledWith({ operation: 'get' });
      expect(customTypes.list).toHaveBeenCalledWith({ spaceId: 'space-a', status: 'pending' });
    });

    it('approves with the create privilege, as the current user, and audits the approval', async () => {
      await decideCustomConnectorType(createContext(), '.custom-deploy', 'approve');

      expect(authorization.ensureAuthorized).toHaveBeenCalledWith({ operation: 'create' });
      expect(customTypes.approve).toHaveBeenCalledWith({
        spaceId: 'space-a',
        connectorId: '.custom-deploy',
        decidedBy: 'jane',
      });
      expect(customTypes.reject).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ action: ConnectorAuditAction.APPROVE_CUSTOM_TYPE }),
        })
      );
    });

    it('rejects and audits the rejection', async () => {
      await decideCustomConnectorType(createContext(), '.custom-deploy', 'reject');

      expect(customTypes.reject).toHaveBeenCalledWith({
        spaceId: 'space-a',
        connectorId: '.custom-deploy',
        decidedBy: 'jane',
      });
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ action: ConnectorAuditAction.REJECT_CUSTOM_TYPE }),
        })
      );
    });

    it('audits a refused approval and registers nothing', async () => {
      authorization.ensureAuthorized.mockRejectedValue(Boom.forbidden('no'));

      await expect(
        decideCustomConnectorType(createContext(), '.custom-deploy', 'approve')
      ).rejects.toThrow('no');

      expect(customTypes.approve).not.toHaveBeenCalled();
      expect(auditLogger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({
            action: ConnectorAuditAction.APPROVE_CUSTOM_TYPE,
            outcome: 'failure',
          }),
        })
      );
    });

    it('does not audit an approval that failed after the check', async () => {
      customTypes.approve.mockRejectedValue(Boom.conflict('is approved'));

      await expect(
        decideCustomConnectorType(createContext(), '.custom-deploy', 'approve')
      ).rejects.toThrow('is approved');

      expect(auditLogger.log).not.toHaveBeenCalled();
    });
  });
});
