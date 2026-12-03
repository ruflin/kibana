/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { httpServiceMock } from '@kbn/core/server/mocks';
import { licenseStateMock } from '../../lib/license_state.mock';
import { mockHandlerArguments } from '../_mock_handler_arguments';
import { verifyAccessAndContext } from '../verify_access_and_context';
import { DEFAULT_ACTION_ROUTE_SECURITY } from '../constants';
import { actionsClientMock } from '../../mocks';
import {
  MAX_ACCESS_RULES,
  MAX_CUSTOM_CONNECTOR_YAML_LENGTH,
  MAX_MEMORY_LENGTH,
  MAX_USER_CONTEXT_LENGTH,
} from '../../lib/agent_extensions';
import { connectorAgentSettingsRoutes } from './agent_settings';
import { customConnectorTypeRoutes } from './custom_connector_types';

jest.mock('../verify_access_and_context', () => ({
  verifyAccessAndContext: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  (verifyAccessAndContext as jest.Mock).mockImplementation((license, handler) => handler);
});

const validSettings = {
  directApiAccess: true,
  accessMode: 'rules',
  accessRules: [{ effect: 'allow', url: 'https://deploy.internal/api/*', methods: ['GET'] }],
  learning: true,
  userContext: 'Deployment service of team A.',
};

describe('connectorAgentSettingsRoutes', () => {
  const setup = () => {
    const router = httpServiceMock.createRouter();
    connectorAgentSettingsRoutes(router, licenseStateMock.create());
    return router;
  };

  it('registers every route as internal under the connector, with the actions authorization model', () => {
    const router = setup();

    const registered = [
      ...router.get.mock.calls,
      ...router.put.mock.calls,
      ...router.post.mock.calls,
    ].map(([config]) => config);

    expect(registered.map(({ path }) => path).sort()).toEqual([
      '/internal/actions/connector/{id}/agent_settings',
      '/internal/actions/connector/{id}/agent_settings',
      '/internal/actions/connector/{id}/agent_settings/memory',
      '/internal/actions/connector/{id}/agent_settings/user_context_proposal',
      '/internal/actions/connector/{id}/agent_settings/user_context_proposal/_resolve',
    ]);
    for (const config of registered) {
      expect(config.options?.access).toBe('internal');
      expect(config.security).toEqual(DEFAULT_ACTION_ROUTE_SECURITY);
    }
  });

  it('reads the settings of a connector', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.getAgentSettings.mockResolvedValue({ connectorId: 'c1' } as never);
    const [, handler] = router.get.mock.calls[0];
    const [context, req, res] = mockHandlerArguments({ actionsClient }, { params: { id: 'c1' } }, [
      'ok',
    ]);

    const result = await handler(context, req, res);

    expect(actionsClient.getAgentSettings).toHaveBeenCalledWith({ id: 'c1' });
    expect(result).toEqual({ body: { connectorId: 'c1' } });
  });

  describe('PUT settings', () => {
    it('hands the settings to the client', async () => {
      const router = setup();
      const actionsClient = actionsClientMock.create();
      actionsClient.updateAgentSettings.mockResolvedValue({ connectorId: 'c1' } as never);
      const [, handler] = router.put.mock.calls[0];
      const [context, req, res] = mockHandlerArguments(
        { actionsClient },
        { params: { id: 'c1' }, body: validSettings },
        ['ok']
      );

      await handler(context, req, res);

      expect(actionsClient.updateAgentSettings).toHaveBeenCalledWith({
        id: 'c1',
        settings: validSettings,
      });
    });

    it('accepts valid settings and rejects unknown fields', () => {
      const [config] = setup().put.mock.calls[0];
      const body = (config.validate as { request: { body: { validate: (v: unknown) => unknown } } })
        .request.body;

      expect(() => body.validate(validSettings)).not.toThrow();
      expect(() => body.validate({ ...validSettings, memory: 'x' })).toThrow();
    });

    it.each([
      ['an unknown effect', { accessRules: [{ effect: 'maybe', url: '*', methods: ['GET'] }] }],
      ['an unknown method', { accessRules: [{ effect: 'allow', url: '*', methods: ['TRACE'] }] }],
      ['no methods', { accessRules: [{ effect: 'allow', url: '*', methods: [] }] }],
      ['an unknown access mode', { accessMode: 'some' }],
      [
        'too many rules',
        {
          accessRules: Array.from({ length: MAX_ACCESS_RULES + 1 }, () => ({
            effect: 'allow',
            url: '*',
            methods: ['GET'],
          })),
        },
      ],
      ['a too long user context', { userContext: 'x'.repeat(MAX_USER_CONTEXT_LENGTH + 1) }],
      [
        'a too long rule url',
        { accessRules: [{ effect: 'allow', url: 'h'.repeat(2049), methods: ['GET'] }] },
      ],
    ])('rejects %s', (_name, override) => {
      const [config] = setup().put.mock.calls[0];
      const body = (config.validate as { request: { body: { validate: (v: unknown) => unknown } } })
        .request.body;

      expect(() => body.validate({ ...validSettings, ...override })).toThrow();
    });

    it('bounds the connector id', () => {
      const [config] = setup().put.mock.calls[0];
      const params = (
        config.validate as { request: { params: { validate: (v: unknown) => unknown } } }
      ).request.params;

      expect(() => params.validate({ id: '' })).toThrow();
      expect(() => params.validate({ id: 'x'.repeat(256) })).toThrow();
      expect(() => params.validate({ id: 'c1' })).not.toThrow();
    });
  });

  it('writes memory, bounded', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.writeAgentMemory.mockResolvedValue({} as never);
    const [config, handler] = router.put.mock.calls[1];
    const [context, req, res] = mockHandlerArguments(
      { actionsClient },
      { params: { id: 'c1' }, body: { memory: 'learned' } },
      ['ok']
    );

    await handler(context, req, res);

    expect(config.path).toBe('/internal/actions/connector/{id}/agent_settings/memory');
    expect(actionsClient.writeAgentMemory).toHaveBeenCalledWith({ id: 'c1', memory: 'learned' });
    const body = (config.validate as { request: { body: { validate: (v: unknown) => unknown } } })
      .request.body;
    expect(() => body.validate({ memory: 'x'.repeat(MAX_MEMORY_LENGTH + 1) })).toThrow();
  });

  it('proposes user context and resolves the proposal', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.proposeAgentUserContext.mockResolvedValue({} as never);
    actionsClient.resolveAgentUserContextProposal.mockResolvedValue({} as never);

    const [, propose] = router.post.mock.calls[0];
    const [proposeContext, proposeReq, proposeRes] = mockHandlerArguments(
      { actionsClient },
      { params: { id: 'c1' }, body: { text: 'proposed', reason: 'seen twice' } },
      ['ok']
    );
    await propose(proposeContext, proposeReq, proposeRes);
    expect(actionsClient.proposeAgentUserContext).toHaveBeenCalledWith({
      id: 'c1',
      text: 'proposed',
      reason: 'seen twice',
    });

    const [, resolve] = router.post.mock.calls[1];
    const [resolveContext, resolveReq, resolveRes] = mockHandlerArguments(
      { actionsClient },
      { params: { id: 'c1' }, body: { decision: 'approve' } },
      ['ok']
    );
    await resolve(resolveContext, resolveReq, resolveRes);
    expect(actionsClient.resolveAgentUserContextProposal).toHaveBeenCalledWith({
      id: 'c1',
      decision: 'approve',
    });
  });

  it('refuses an empty proposal and an unknown decision', () => {
    const router = setup();
    const proposeBody = (
      router.post.mock.calls[0][0].validate as {
        request: { body: { validate: (v: unknown) => unknown } };
      }
    ).request.body;
    const resolveBody = (
      router.post.mock.calls[1][0].validate as {
        request: { body: { validate: (v: unknown) => unknown } };
      }
    ).request.body;

    expect(() => proposeBody.validate({ text: '' })).toThrow();
    expect(() => resolveBody.validate({ decision: 'maybe' })).toThrow();
  });
});

describe('customConnectorTypeRoutes', () => {
  const setup = () => {
    const router = httpServiceMock.createRouter();
    customConnectorTypeRoutes(router, licenseStateMock.create());
    return router;
  };

  it('registers every route as internal with the actions authorization model', () => {
    const router = setup();

    const registered = [...router.get.mock.calls, ...router.post.mock.calls].map(
      ([config]) => config
    );

    expect(registered.map(({ path }) => path).sort()).toEqual([
      '/internal/actions/custom_connector_types',
      '/internal/actions/custom_connector_types',
      '/internal/actions/custom_connector_types/_validate',
      '/internal/actions/custom_connector_types/{id}/_decide',
    ]);
    for (const config of registered) {
      expect(config.options?.access).toBe('internal');
      expect(config.security).toEqual(DEFAULT_ACTION_ROUTE_SECURITY);
    }
  });

  it('validates a draft without storing it', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.validateCustomConnectorType.mockReturnValue({ valid: false, errors: ['x'] });
    const [config, handler] = router.post.mock.calls[0];
    const [context, req, res] = mockHandlerArguments(
      { actionsClient },
      { body: { yaml: 'id: .custom-x' } },
      ['ok']
    );

    const result = await handler(context, req, res);

    expect(config.path).toBe('/internal/actions/custom_connector_types/_validate');
    expect(actionsClient.validateCustomConnectorType).toHaveBeenCalledWith({
      yaml: 'id: .custom-x',
    });
    expect(actionsClient.proposeCustomConnectorType).not.toHaveBeenCalled();
    expect(result).toEqual({ body: { valid: false, errors: ['x'] } });
  });

  it('proposes a draft', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.proposeCustomConnectorType.mockResolvedValue({ status: 'pending' } as never);
    const [config, handler] = router.post.mock.calls[1];
    const [context, req, res] = mockHandlerArguments(
      { actionsClient },
      { body: { yaml: 'id: .custom-x' } },
      ['ok']
    );

    const result = await handler(context, req, res);

    expect(config.path).toBe('/internal/actions/custom_connector_types');
    expect(actionsClient.proposeCustomConnectorType).toHaveBeenCalledWith({
      yaml: 'id: .custom-x',
    });
    expect(result).toEqual({ body: { status: 'pending' } });
  });

  it('lists the drafts of the space, optionally by status', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.listCustomConnectorTypes.mockResolvedValue([]);
    const [config, handler] = router.get.mock.calls[0];
    const [context, req, res] = mockHandlerArguments(
      { actionsClient },
      { query: { status: 'pending' } },
      ['ok']
    );

    const result = await handler(context, req, res);

    expect(actionsClient.listCustomConnectorTypes).toHaveBeenCalledWith({ status: 'pending' });
    expect(result).toEqual({ body: { types: [] } });
    const query = (config.validate as { request: { query: { validate: (v: unknown) => unknown } } })
      .request.query;
    expect(() => query.validate({ status: 'deleted' })).toThrow();
  });

  it('approves or rejects a draft', async () => {
    const router = setup();
    const actionsClient = actionsClientMock.create();
    actionsClient.decideCustomConnectorType.mockResolvedValue({ status: 'approved' } as never);
    const [, handler] = router.post.mock.calls[2];
    const [context, req, res] = mockHandlerArguments(
      { actionsClient },
      { params: { id: '.custom-deploy' }, body: { decision: 'approve' } },
      ['ok']
    );

    await handler(context, req, res);

    expect(actionsClient.decideCustomConnectorType).toHaveBeenCalledWith({
      connectorId: '.custom-deploy',
      decision: 'approve',
    });
  });

  it('bounds the size of a draft and rejects an empty one', () => {
    const router = setup();
    const body = (
      router.post.mock.calls[1][0].validate as {
        request: { body: { validate: (v: unknown) => unknown } };
      }
    ).request.body;

    expect(() => body.validate({ yaml: '' })).toThrow();
    expect(() =>
      body.validate({ yaml: 'x'.repeat(MAX_CUSTOM_CONNECTOR_YAML_LENGTH + 1) })
    ).toThrow();
    expect(() =>
      body.validate({ yaml: 'x'.repeat(MAX_CUSTOM_CONNECTOR_YAML_LENGTH) })
    ).not.toThrow();
  });
});
