/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Boom from '@hapi/boom';
import { httpServerMock } from '@kbn/core/server/mocks';
import { ToolResultType } from '@kbn/agent-builder-common/tools/tool_result';
import type {
  ToolHandlerContext,
  ToolHandlerStandardReturn,
} from '@kbn/agent-builder-server/tools';
import type { PluginStartContract as ActionsPluginStart } from '@kbn/actions-plugin/server';
import {
  createProposeConnectorTypeTool,
  createValidateConnectorTypeDraftTool,
} from './draft_connector_type';
import { connectorAuthoringSkill } from './connector_authoring_skill';

const request = httpServerMock.createKibanaRequest();
const context = { request } as unknown as ToolHandlerContext;

const createActionsClient = () => ({
  validateCustomConnectorType: jest.fn(),
  proposeCustomConnectorType: jest.fn(),
  decideCustomConnectorType: jest.fn(),
});

const createActionsStart = (actionsClient: ReturnType<typeof createActionsClient>) =>
  ({
    getActionsClientWithRequest: jest.fn().mockResolvedValue(actionsClient),
  }) as unknown as ActionsPluginStart;

const run = async (
  tool: ReturnType<typeof createProposeConnectorTypeTool>,
  yaml = 'id: .custom-deploy'
) => (await tool.handler({ yaml }, context)) as ToolHandlerStandardReturn;

describe('connector type draft tools', () => {
  let actionsClient: ReturnType<typeof createActionsClient>;
  let actionsStart: ActionsPluginStart;

  beforeEach(() => {
    actionsClient = createActionsClient();
    actionsStart = createActionsStart(actionsClient);
  });

  describe('validate_connector_type_draft', () => {
    const create = () =>
      createValidateConnectorTypeDraftTool({ getActionsStart: async () => actionsStart });

    it('checks the draft as the user of the request and returns what the check found', async () => {
      const check = { valid: false, errors: ['id: must start with ".custom-".'] };
      actionsClient.validateCustomConnectorType.mockReturnValue(check);

      const { results } = await run(create(), 'id: .github');

      expect(actionsStart.getActionsClientWithRequest).toHaveBeenCalledWith(request);
      expect(actionsClient.validateCustomConnectorType).toHaveBeenCalledWith({
        yaml: 'id: .github',
      });
      expect(results).toEqual([
        expect.objectContaining({ type: ToolResultType.other, data: check }),
      ]);
    });

    it('stores nothing', async () => {
      actionsClient.validateCustomConnectorType.mockReturnValue({ valid: true });

      await run(create());

      expect(actionsClient.proposeCustomConnectorType).not.toHaveBeenCalled();
    });

    it('returns an error result when the extension is not enabled', async () => {
      actionsClient.validateCustomConnectorType.mockImplementation(() => {
        throw Boom.notFound('Agent extensions for connectors are not enabled.');
      });

      const { results } = await run(create());

      expect(results).toEqual([
        expect.objectContaining({
          type: ToolResultType.error,
          data: expect.objectContaining({
            message: expect.stringContaining('Agent extensions for connectors are not enabled.'),
          }),
        }),
      ]);
    });

    it('bounds the draft', () => {
      const { schema } = create();
      expect(schema.safeParse({ yaml: '' }).success).toBe(false);
      expect(schema.safeParse({ yaml: 'x'.repeat(100_001) }).success).toBe(false);
      expect(schema.safeParse({ yaml: 'x'.repeat(100_000) }).success).toBe(true);
    });
  });

  describe('propose_connector_type', () => {
    const create = () =>
      createProposeConnectorTypeTool({ getActionsStart: async () => actionsStart });

    it('stores the draft as pending and tells the agent a user has to approve it', async () => {
      actionsClient.proposeCustomConnectorType.mockResolvedValue({
        connectorId: '.custom-deploy',
        version: '1.0',
        status: 'pending',
        yaml: 'id: .custom-deploy',
        spaceId: 'default',
      });

      const { results } = await run(create());

      expect(actionsClient.proposeCustomConnectorType).toHaveBeenCalledWith({
        yaml: 'id: .custom-deploy',
      });
      expect(results).toEqual([
        expect.objectContaining({
          type: ToolResultType.other,
          data: {
            connector_type: '.custom-deploy',
            version: '1.0',
            status: 'pending',
            next_step: expect.stringContaining('A user has to approve this proposal'),
          },
        }),
      ]);
    });

    it('does not hand the draft or the space back to the agent', async () => {
      actionsClient.proposeCustomConnectorType.mockResolvedValue({
        connectorId: '.custom-deploy',
        version: '1.0',
        status: 'pending',
        yaml: 'secret-looking text',
        spaceId: 'internal-space',
      });

      const { results } = await run(create());

      expect(JSON.stringify(results)).not.toContain('secret-looking text');
      expect(JSON.stringify(results)).not.toContain('internal-space');
    });

    it('returns the problems of an invalid draft as an error the agent can act on', async () => {
      actionsClient.proposeCustomConnectorType.mockRejectedValue(
        Boom.badRequest('id: ".github" must start with ".custom-".')
      );

      const { results } = await run(create());

      expect(results).toEqual([
        expect.objectContaining({
          type: ToolResultType.error,
          data: expect.objectContaining({
            message: expect.stringContaining('must start with ".custom-"'),
          }),
        }),
      ]);
    });

    it('returns a conflict, for example an approved type that cannot change, as an error', async () => {
      actionsClient.proposeCustomConnectorType.mockRejectedValue(
        Boom.conflict('is approved and cannot change. Propose the new definition under a new id.')
      );

      const { results } = await run(create());

      expect(results[0].type).toBe(ToolResultType.error);
    });

    it('never approves, and has no way to', async () => {
      actionsClient.proposeCustomConnectorType.mockResolvedValue({
        connectorId: '.custom-deploy',
        version: '1.0',
        status: 'pending',
      });

      await run(create());

      expect(actionsClient.decideCustomConnectorType).not.toHaveBeenCalled();
    });
  });

  describe('the skill', () => {
    it('gives the agent the two tools and no tool that approves', async () => {
      const skill = connectorAuthoringSkill({ getActionsStart: async () => actionsStart });
      const tools = await (skill.getInlineTools?.() ?? []);
      const toolIds = tools.map(({ id }) => id);

      expect(toolIds).toEqual(
        expect.arrayContaining(['validate_connector_type_draft', 'propose_connector_type'])
      );
      expect(toolIds.filter((id) => /approve|decide/.test(id))).toEqual([]);
    });

    it('tells the agent the rules a custom connector type has to follow', () => {
      const { content } = connectorAuthoringSkill({ getActionsStart: async () => actionsStart });

      expect(content).toContain('.custom-');
      expect(content).toContain('{{ config.baseUrl }}');
      expect(content).toContain('Only `GET` requests');
    });
  });
});
