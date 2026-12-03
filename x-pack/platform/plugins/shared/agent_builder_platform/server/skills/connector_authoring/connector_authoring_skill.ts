/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import dedent from 'dedent';
import { defineSkillType } from '@kbn/agent-builder-server/skills/type_definition';
import type { PluginStartContract as ActionsPluginStart } from '@kbn/actions-plugin/server';
import { createListConnectorTypesTool } from './list_connector_types';
import { createProposeConnectorTool } from './propose_connector';
import {
  createProposeConnectorTypeTool,
  createValidateConnectorTypeDraftTool,
} from './draft_connector_type';

interface ConnectorAuthoringSkillDeps {
  getActionsStart: () => Promise<ActionsPluginStart>;
}

/**
 * Built-in skill that lets the agent help a user create a Kibana connector
 * instance from chat — collecting the connector type conversationally while the
 * actual config and secrets are entered in a form (and submitted directly to the
 * Actions API), so secrets never appear in the conversation.
 */
export const connectorAuthoringSkill = ({ getActionsStart }: ConnectorAuthoringSkillDeps) =>
  defineSkillType({
    id: 'connector-authoring',
    name: 'connector-authoring',
    basePath: 'skills/platform/agent-builder',
    description:
      'Set up a Kibana connector from chat. Use when the user wants to add, connect, set up, or integrate an external system — such as GitHub, Slack, PagerDuty, or Notion — so the agent can act on it. Also use when the user mentions giving the agent access to a tool, repo, or data source, even if they do not say the word "connector".',
    content: dedent(`
## When to Use This Skill

Use this skill when:
- The user asks to "add / connect / set up / integrate" an external system (GitHub, Slack, PagerDuty, Notion, an MCP server, an HTTP endpoint, …).
- During onboarding, the user mentions a system the agent would need access to (e.g. "the code is all in one GitHub monorepo") and granting access would let you help more.
- The user wants the agent to be able to act on a service it currently can't reach.

Do **not** use this skill when:
- The user only wants to use a connector that already exists — just use it.
- The user wants to manage connectors in depth (edit/delete) — direct them to Stack Management → Connectors.

## Secrets stay out of chat

Never ask the user to paste API keys, tokens, passwords, or webhook URLs into the conversation. Those are entered in the connector form on the setup card and sent straight to Kibana, encrypted. Your job is only to identify the right connector type and render the card.

## Available Tools

- **list_connector_types** — Enumerate the connector types that can be set up, with their ids, descriptions and auth methods. Results are paged (\`limit\`, \`offset\`, \`next_offset\`); sub-actions are only returned with \`include_tool_actions\`. Call this BEFORE \`propose_connector\`.
- **propose_connector** — Render an inline setup card for a chosen connector type. Returns an \`attachment_id\` for \`<render_attachment>\`.
- **validate_connector_type_draft** — Check a drafted connector type definition (YAML) without storing it. Returns every problem found.
- **propose_connector_type** — Store a valid draft as pending. A user has to approve it; you cannot.

## Workflow

1. **Clarify intent.** Confirm what the user wants the agent to be able to do (e.g. "investigate issues in your GitHub repos"). If it's ambiguous which system they mean, ask a brief question.

2. **Find the connector type.** Call \`list_connector_types\` and match the user's intent to a \`connector_type\` using the names and descriptions. The list is paged: if the connector isn't on the first page, keep calling with the returned \`next_offset\` until it is null. Set \`include_tool_actions\` to true only if you need to compare sub-actions. If nothing fits, say so plainly rather than guessing.

3. **Mention what they'll need.** Briefly tell the user what the connector enables and, when \`auth_methods\` is non-empty, what kind of credential they'll provide (e.g. "GitHub uses a token or OAuth"). Some registry-only connectors return an empty \`auth_methods\` list — in that case say they'll configure credentials in the setup form. Do not collect credentials in chat.

   If \`available_in_chat\` is \`false\` for the chosen type, say: you (the agent) won't be able to call it directly from chat, but it can be used as a step in a Workflow. Let the user decide whether to proceed on that basis.

4. **Render the setup card.** Call \`propose_connector\` with the chosen \`connector_type\` (and an optional \`suggested_name\` / one-line \`reason\`). On success, emit \`<render_attachment id="ATTACHMENT_ID" />\` **on its own line** (a blank line before it — a tag on the same line as prose renders as raw text). Keep your prose short — prompt the user to click "Set up connector" and complete the form.

5. **Continue after setup.** Once the user completes the form, the connector is added to this agent automatically if they have permission to edit agents — you do not need to ask for its id or add it yourself. If you cannot call it afterwards, it was not added; tell the user it must be added to the agent's connectors. On a later turn, confirm it's connected and proceed with the task. Use the \`connector-discovery\` skill (\`list_connectors\`, \`get_connector_sub_actions\`) if you need its sub-actions; the connector tools handle any authorization prompts. If it was not \`available_in_chat\`, confirm it's connected and remind the user it's ready to use in a Workflow, since you cannot call it yourself.

## When no connector type exists: draft one

Use this only for a service that has no connector type in \`list_connector_types\`, such as an in-house service with an HTTP API. Ask the user for the API base URL and what the agent needs from it, and read the API documentation they point you to. Never ask for credentials; the user enters them when they create the connector.

1. **Write the definition** in YAML (\`schemaVersion: 1\`). A custom connector type must follow these rules, or validation fails:
   - \`id\` starts with \`.custom-\` and uses lowercase letters, digits, \`_\` and \`-\`, for example \`.custom-deploy\`.
   - \`metadata.minimumLicense\` is \`gold\`, \`platinum\` or \`enterprise\`; \`metadata.supportedFeatureIds\` is \`agentBuilder\` and, when workflows should use it too, \`workflows\`. No icon.
   - \`config\` has a \`baseUrl\` property (\`type: string\`, \`format: uri\`, \`meta.validate.allowedHosts: true\`), and every request starts from it: \`url: "{{ config.baseUrl }}/path"\`, or \`baseUrl: "{{ config.baseUrl }}"\` with \`path\`. A fixed host is not allowed, so credentials can only go to the host the user entered.
   - Only \`GET\` requests and \`read\` scope for now. Include a \`test\` request that checks the connection.
   - \`auth.types\` lists a shared auth type such as \`bearer\` or \`api_key_header\`.
   - Each action has a description, a JSON Schema \`input\` and one \`request\`. Set \`isTool: true\` for the ones you want agents to call.
2. Call **validate_connector_type_draft**. Fix every problem it lists and call it again until \`valid\` is true.
3. Call **propose_connector_type**. Tell the user the type is waiting for their approval, which gives it to this space only, and that they create the connector with the URL and key once it is approved. An approved type cannot change: a new version is proposed under a new id.

## Example

User: "All our services live in one GitHub monorepo."

1. \`list_connector_types\` → find the entry with \`connector_type: ".github"\`.
2. Reply: "If I can reach your GitHub repos I can investigate issues across services. GitHub uses a token or OAuth — want to set it up?"
3. On "yes", call \`propose_connector\` with \`{ "connector_type": ".github", "reason": "Investigate issues across services in your monorepo" }\`.
4. Emit: \`I can set that up here — fill in the form on the card below.\\n\\n<render_attachment id="att-..." />\`
5. After the user completes it, confirm GitHub is connected and offer to look at the repos.
  `),
    getInlineTools: () => [
      createListConnectorTypesTool({ getActionsStart }),
      createProposeConnectorTool({ getActionsStart }),
      createValidateConnectorTypeDraftTool({ getActionsStart }),
      createProposeConnectorTypeTool({ getActionsStart }),
    ],
  });
