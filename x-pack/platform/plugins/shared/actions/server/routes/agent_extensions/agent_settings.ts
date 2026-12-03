/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { IRouter } from '@kbn/core/server';
import { schema } from '@kbn/config-schema';
import type { ActionsRequestHandlerContext } from '../../types';
import { INTERNAL_BASE_ACTION_API_PATH } from '../../../common';
import type { ILicenseState } from '../../lib';
import {
  ACCESS_RULE_METHODS,
  MAX_ACCESS_RULES,
  MAX_ACCESS_RULE_URL_LENGTH,
  MAX_MEMORY_LENGTH,
  MAX_PROPOSAL_REASON_LENGTH,
  MAX_USER_CONTEXT_LENGTH,
} from '../../lib/agent_extensions';
import { verifyAccessAndContext } from '../verify_access_and_context';
import { DEFAULT_ACTION_ROUTE_SECURITY } from '../constants';

const BASE_PATH = `${INTERNAL_BASE_ACTION_API_PATH}/connector/{id}/agent_settings`;

const paramsSchema = schema.object({
  id: schema.string({ minLength: 1, maxLength: 255 }),
});

const accessRuleSchema = schema.object({
  effect: schema.oneOf([schema.literal('allow'), schema.literal('deny')]),
  url: schema.string({ minLength: 1, maxLength: MAX_ACCESS_RULE_URL_LENGTH }),
  methods: schema.arrayOf(
    schema.oneOf([
      schema.literal('GET'),
      schema.literal('POST'),
      schema.literal('PUT'),
      schema.literal('PATCH'),
      schema.literal('DELETE'),
    ]),
    { minSize: 1, maxSize: ACCESS_RULE_METHODS.length }
  ),
});

const route = (summary: string, description: string) => ({
  security: DEFAULT_ACTION_ROUTE_SECURITY,
  options: { access: 'internal' as const, summary, description, tags: ['oas-tag:connectors'] },
});

/** What the user lets agents do with a connector, and what the connector learned. */
export const connectorAgentSettingsRoutes = (
  router: IRouter<ActionsRequestHandlerContext>,
  licenseState: ILicenseState
) => {
  router.get(
    {
      path: BASE_PATH,
      ...route(
        'Get the agent settings of a connector',
        'Direct API access, access rules, learning, user context and memory. A connector without stored settings has the access it had before the settings.'
      ),
      validate: { request: { params: paramsSchema } },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({ body: await actionsClient.getAgentSettings({ id: req.params.id }) });
      })
    )
  );

  router.put(
    {
      path: BASE_PATH,
      ...route(
        'Set what agents may do with a connector',
        'Replaces the settings a user owns. Keeps memory and a pending user context proposal.'
      ),
      validate: {
        request: {
          params: paramsSchema,
          body: schema.object({
            directApiAccess: schema.boolean(),
            accessMode: schema.oneOf([schema.literal('allow_all'), schema.literal('rules')]),
            accessRules: schema.arrayOf(accessRuleSchema, { maxSize: MAX_ACCESS_RULES }),
            learning: schema.boolean(),
            userContext: schema.string({ maxLength: MAX_USER_CONTEXT_LENGTH }),
          }),
        },
      },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: await actionsClient.updateAgentSettings({
            id: req.params.id,
            settings: req.body,
          }),
        });
      })
    )
  );

  router.put(
    {
      path: `${BASE_PATH}/memory`,
      ...route(
        'Write the memory of a connector',
        'The agent replaces what the connector remembers. Fails while learning is off.'
      ),
      validate: {
        request: {
          params: paramsSchema,
          body: schema.object({ memory: schema.string({ maxLength: MAX_MEMORY_LENGTH }) }),
        },
      },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: await actionsClient.writeAgentMemory({
            id: req.params.id,
            memory: req.body.memory,
          }),
        });
      })
    )
  );

  router.post(
    {
      path: `${BASE_PATH}/user_context_proposal`,
      ...route(
        'Propose user context for a connector',
        'The agent proposes new user context. It applies only after a user approves it. Fails while learning is off.'
      ),
      validate: {
        request: {
          params: paramsSchema,
          body: schema.object({
            text: schema.string({ minLength: 1, maxLength: MAX_USER_CONTEXT_LENGTH }),
            reason: schema.maybe(schema.string({ maxLength: MAX_PROPOSAL_REASON_LENGTH })),
          }),
        },
      },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: await actionsClient.proposeAgentUserContext({
            id: req.params.id,
            ...req.body,
          }),
        });
      })
    )
  );

  router.post(
    {
      path: `${BASE_PATH}/user_context_proposal/_resolve`,
      ...route(
        'Approve or reject the user context proposal of a connector',
        'A user applies the pending proposal as the user context, or drops it.'
      ),
      validate: {
        request: {
          params: paramsSchema,
          body: schema.object({
            decision: schema.oneOf([schema.literal('approve'), schema.literal('reject')]),
          }),
        },
      },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: await actionsClient.resolveAgentUserContextProposal({
            id: req.params.id,
            decision: req.body.decision,
          }),
        });
      })
    )
  );
};
