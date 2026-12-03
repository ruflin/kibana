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
import { MAX_CUSTOM_CONNECTOR_YAML_LENGTH } from '../../lib/agent_extensions';
import { verifyAccessAndContext } from '../verify_access_and_context';
import { DEFAULT_ACTION_ROUTE_SECURITY } from '../constants';

const BASE_PATH = `${INTERNAL_BASE_ACTION_API_PATH}/custom_connector_types`;

const yamlSchema = schema.string({ minLength: 1, maxLength: MAX_CUSTOM_CONNECTOR_YAML_LENGTH });

const route = (summary: string, description: string) => ({
  security: DEFAULT_ACTION_ROUTE_SECURITY,
  options: { access: 'internal' as const, summary, description, tags: ['oas-tag:connectors'] },
});

/** Connector types that a user or an agent drafts in YAML and a user approves. */
export const customConnectorTypeRoutes = (
  router: IRouter<ActionsRequestHandlerContext>,
  licenseState: ILicenseState
) => {
  router.post(
    {
      path: `${BASE_PATH}/_validate`,
      ...route(
        'Validate a drafted connector type',
        'Checks a connector type definition in YAML the way Kibana will load it, plus the rules for custom types, and returns every problem. Stores nothing.'
      ),
      validate: { request: { body: schema.object({ yaml: yamlSchema }) } },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({ body: actionsClient.validateCustomConnectorType({ yaml: req.body.yaml }) });
      })
    )
  );

  router.post(
    {
      path: BASE_PATH,
      ...route(
        'Propose a connector type',
        'Stores a valid drafted connector type as pending in this space. It becomes a connector type only when a user approves it.'
      ),
      validate: { request: { body: schema.object({ yaml: yamlSchema }) } },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: await actionsClient.proposeCustomConnectorType({ yaml: req.body.yaml }),
        });
      })
    )
  );

  router.get(
    {
      path: BASE_PATH,
      ...route('List the proposed connector types', 'The custom connector types of this space.'),
      validate: {
        request: {
          query: schema.object({
            status: schema.maybe(
              schema.oneOf([
                schema.literal('pending'),
                schema.literal('approved'),
                schema.literal('rejected'),
              ])
            ),
          }),
        },
      },
    },
    router.handleLegacyErrors(
      verifyAccessAndContext(licenseState, async (context, req, res) => {
        const actionsClient = (await context.actions).getActionsClient();
        return res.ok({
          body: {
            types: await actionsClient.listCustomConnectorTypes({ status: req.query.status }),
          },
        });
      })
    )
  );

  router.post(
    {
      path: `${BASE_PATH}/{id}/_decide`,
      ...route(
        'Approve or reject a proposed connector type',
        'Approving registers the type in this space, on every node, without a restart. An approved type cannot change.'
      ),
      validate: {
        request: {
          params: schema.object({ id: schema.string({ minLength: 1, maxLength: 64 }) }),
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
          body: await actionsClient.decideCustomConnectorType({
            connectorId: req.params.id,
            decision: req.body.decision,
          }),
        });
      })
    )
  );
};
