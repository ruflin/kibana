/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { z, lazySchema } from '@kbn/zod/v4';
import { ToolType } from '@kbn/agent-builder-common';
import { ToolResultType } from '@kbn/agent-builder-common/tools/tool_result';
import { getToolResultId, createErrorResult } from '@kbn/agent-builder-server';
import type { BuiltinSkillBoundedTool } from '@kbn/agent-builder-server/skills';
import type { PluginStartContract as ActionsPluginStart } from '@kbn/actions-plugin/server';

// Matches the limit of the actions routes, which check the same draft.
const MAX_DRAFT_YAML_LENGTH = 100_000;

const draftSchema = lazySchema(() =>
  z.object({
    yaml: z
      .string()
      .min(1)
      .max(MAX_DRAFT_YAML_LENGTH)
      .describe(
        'The complete connector type definition in YAML (schemaVersion 1), as described in the skill.'
      ),
  })
);

export type DraftConnectorTypeInput = z.infer<typeof draftSchema>;

interface DraftConnectorTypeToolDeps {
  getActionsStart: () => Promise<ActionsPluginStart>;
}

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const createValidateConnectorTypeDraftTool = ({
  getActionsStart,
}: DraftConnectorTypeToolDeps): BuiltinSkillBoundedTool<typeof draftSchema> => ({
  id: 'validate_connector_type_draft',
  type: ToolType.builtin,
  description:
    'Check a drafted connector type definition (YAML) the way Kibana will load it, without storing anything. Returns `valid: true` with a summary, or every problem found so you can fix the draft in one round. Call this until the draft is valid, then call `propose_connector_type`.',
  schema: draftSchema,
  confirmation: { askUser: 'never' },
  handler: async ({ yaml }, { request }) => {
    try {
      const actionsClient = await (await getActionsStart()).getActionsClientWithRequest(request);
      const check = actionsClient.validateCustomConnectorType({ yaml });
      return {
        results: [{ tool_result_id: getToolResultId(), type: ToolResultType.other, data: check }],
      };
    } catch (error) {
      return {
        results: [
          createErrorResult({
            message: `Could not check the connector type draft: ${getErrorMessage(error)}`,
          }),
        ],
      };
    }
  },
});

export const createProposeConnectorTypeTool = ({
  getActionsStart,
}: DraftConnectorTypeToolDeps): BuiltinSkillBoundedTool<typeof draftSchema> => ({
  id: 'propose_connector_type',
  type: ToolType.builtin,
  description:
    'Propose a drafted connector type (YAML) for a service that has no connector type. The draft is checked and stored as pending in this space. It becomes a connector type only when a user approves it; you cannot approve it and it does nothing until then. Call `validate_connector_type_draft` first.',
  schema: draftSchema,
  confirmation: { askUser: 'never' },
  handler: async ({ yaml }, { request }) => {
    try {
      const actionsClient = await (await getActionsStart()).getActionsClientWithRequest(request);
      const { connectorId, version, status } = await actionsClient.proposeCustomConnectorType({
        yaml,
      });
      return {
        results: [
          {
            tool_result_id: getToolResultId(),
            type: ToolResultType.other,
            data: {
              connector_type: connectorId,
              version,
              status,
              next_step:
                'A user has to approve this proposal before the connector type exists. Tell the user it is waiting for their approval; do not try to use it before then.',
            },
          },
        ],
      };
    } catch (error) {
      return {
        results: [
          createErrorResult({
            message: `Could not propose the connector type: ${getErrorMessage(error)}`,
          }),
        ],
      };
    }
  },
});
