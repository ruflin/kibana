/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import {
  DeclarativeConnectorSpecError,
  materializeDeclarativeConnectorSpec,
  parseDeclarativeConnectorSpec,
} from '../../declarative_connectors';
import type { DeclarativeConnectorSpec, DeclarativeRequest } from '../../declarative_connectors';

/** Types a user or an agent adds are marked by this prefix, so they can never shadow a built-in id. */
export const CUSTOM_CONNECTOR_ID_PREFIX = '.custom-';
export const MAX_CUSTOM_CONNECTOR_ID_LENGTH = 64;
export const MAX_CUSTOM_CONNECTOR_YAML_LENGTH = 100_000;

const BASE_URL_TEMPLATE = '{{ config.baseUrl }}';
const BASE_URL_TEMPLATE_PATTERN = /^\{\{\s*config\.baseUrl\s*\}\}/;

export interface CustomConnectorDraftSummary {
  id: string;
  version: string;
  displayName: string;
  actions: Array<{ name: string; method: string; description?: string }>;
}

export type CustomConnectorDraftValidation =
  | { valid: true; summary: CustomConnectorDraftSummary; spec: DeclarativeConnectorSpec }
  | { valid: false; errors: string[] };

/**
 * A request sends the connector's credentials, so its origin must come from the one config field
 * the user entered and the allowed hosts setting checks. A fixed host in a draft would let it
 * send credentials anywhere.
 */
const getRequestErrors = (label: string, request: DeclarativeRequest): string[] => {
  const errors: string[] = [];
  const takesOriginFromConfig =
    request.url !== undefined
      ? BASE_URL_TEMPLATE_PATTERN.test(request.url)
      : request.baseUrl?.trim() === BASE_URL_TEMPLATE;
  if (!takesOriginFromConfig) {
    errors.push(
      `${label}: the request must start from "${BASE_URL_TEMPLATE}" (url: "${BASE_URL_TEMPLATE}/path" or baseUrl: "${BASE_URL_TEMPLATE}" with path); a fixed host is not allowed in a custom connector.`
    );
  }
  if (request.method !== 'GET') {
    errors.push(
      `${label}: only GET requests are allowed in a custom connector for now, found ${request.method}.`
    );
  }
  return errors;
};

const getPolicyErrors = (spec: DeclarativeConnectorSpec): string[] => {
  const errors: string[] = [];

  if (!spec.id.startsWith(CUSTOM_CONNECTOR_ID_PREFIX)) {
    errors.push(`id: "${spec.id}" must start with "${CUSTOM_CONNECTOR_ID_PREFIX}".`);
  }
  if (spec.id.length > MAX_CUSTOM_CONNECTOR_ID_LENGTH) {
    errors.push(`id: must be at most ${MAX_CUSTOM_CONNECTOR_ID_LENGTH} characters.`);
  }
  // The registry refuses a third-party type below gold, so say so now and not at approval.
  if (spec.metadata.minimumLicense === 'basic') {
    errors.push(
      'metadata.minimumLicense: a custom connector needs "gold", "platinum" or "enterprise".'
    );
  }
  if (spec.metadata.icon !== undefined) {
    errors.push('metadata.icon: icons are not supported in a custom connector.');
  }

  const baseUrl = spec.config.properties?.baseUrl;
  if (
    !baseUrl ||
    baseUrl.type !== 'string' ||
    baseUrl.format !== 'uri' ||
    baseUrl.meta?.validate?.allowedHosts !== true
  ) {
    errors.push(
      'config.properties.baseUrl: define it as a string with format "uri" and meta.validate.allowedHosts: true, so the allowed hosts setting applies.'
    );
  }

  for (const [name, action] of Object.entries(spec.actions)) {
    errors.push(...getRequestErrors(`actions.${name}`, action.request));
    if (action.scope !== undefined && action.scope !== 'read') {
      errors.push(
        `actions.${name}: scope "${action.scope}" is not allowed in a custom connector for now, only "read".`
      );
    }
  }
  errors.push(...getRequestErrors('test', spec.test.request));

  return errors;
};

/**
 * Checks a drafted connector definition the way the actions framework will load it, plus the
 * rules for a definition nobody at Elastic signed. Returns every problem found, so an agent can
 * fix a draft in one round.
 */
export const validateCustomConnectorDraft = (yaml: string): CustomConnectorDraftValidation => {
  if (yaml.length === 0 || yaml.length > MAX_CUSTOM_CONNECTOR_YAML_LENGTH) {
    return {
      valid: false,
      errors: [`yaml: must be between 1 and ${MAX_CUSTOM_CONNECTOR_YAML_LENGTH} characters.`],
    };
  }

  let spec: DeclarativeConnectorSpec;
  try {
    spec = parseDeclarativeConnectorSpec(yaml);
    materializeDeclarativeConnectorSpec(spec);
  } catch (error) {
    if (error instanceof DeclarativeConnectorSpecError) {
      return { valid: false, errors: [error.message] };
    }
    return {
      valid: false,
      errors: [
        `The definition cannot be loaded: ${error instanceof Error ? error.message : error}`,
      ],
    };
  }

  const errors = getPolicyErrors(spec);
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    spec,
    summary: {
      id: spec.id,
      version: spec.version,
      displayName: spec.metadata.displayName,
      actions: Object.entries(spec.actions).map(([name, action]) => ({
        name,
        method: action.request.method,
        ...(action.description ? { description: action.description } : {}),
      })),
    },
  };
};
