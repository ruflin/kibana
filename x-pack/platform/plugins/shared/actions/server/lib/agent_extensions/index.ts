/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

export type { AccessRule, AccessRuleMethod, AccessDecision } from './access_rules';
export {
  ACCESS_RULE_METHODS,
  MAX_ACCESS_RULES,
  MAX_ACCESS_RULE_URL_LENGTH,
  evaluateAccessRules,
  narrowHostsByAccessRules,
} from './access_rules';
export { getContextSpaceId } from './get_context_space_id';
export type {
  AccessMode,
  ConnectorAgentSettings,
  ConnectorAgentSettingsInput,
} from './connector_agent_settings/types';
export {
  MAX_MEMORY_LENGTH,
  MAX_PROPOSAL_REASON_LENGTH,
  MAX_USER_CONTEXT_LENGTH,
} from './connector_agent_settings/types';
export type { ConnectorAgentSettingsService } from './connector_agent_settings/connector_agent_settings_service';
export { createConnectorAgentSettingsService } from './connector_agent_settings/connector_agent_settings_service';
export { createConnectorAgentSettingsStorage } from './connector_agent_settings/connector_agent_settings_storage';
export type {
  CustomConnectorTypeRecord,
  CustomConnectorTypeStatus,
} from './custom_connector_types/types';
export { MAX_CUSTOM_CONNECTOR_YAML_LENGTH } from './custom_connector_types/validate_custom_connector_draft';
export type {
  CustomConnectorDraftCheck,
  CustomConnectorTypeService,
} from './custom_connector_types/custom_connector_type_service';
export { createCustomConnectorTypeService } from './custom_connector_types/custom_connector_type_service';
export { createCustomConnectorTypeStorage } from './custom_connector_types/custom_connector_type_storage';

import type { ConnectorAgentSettingsService } from './connector_agent_settings/connector_agent_settings_service';
import type { CustomConnectorTypeService } from './custom_connector_types/custom_connector_type_service';

/** What a connector type or instance can learn and be extended with by agents. */
export interface AgentExtensions {
  settings: ConnectorAgentSettingsService;
  customTypes: CustomConnectorTypeService;
}
