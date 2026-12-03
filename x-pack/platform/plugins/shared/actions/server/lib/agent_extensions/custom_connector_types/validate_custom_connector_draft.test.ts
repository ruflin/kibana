/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import {
  CUSTOM_CONNECTOR_ID_PREFIX,
  MAX_CUSTOM_CONNECTOR_YAML_LENGTH,
  validateCustomConnectorDraft,
} from './validate_custom_connector_draft';
import { DEPLOYMENT_SERVICE_DRAFT } from './deployment_service_draft';

const replaceInDraft = (from: string, to: string): string => {
  expect(DEPLOYMENT_SERVICE_DRAFT).toContain(from);
  return DEPLOYMENT_SERVICE_DRAFT.replace(from, to);
};

const errorsOf = (yaml: string): string[] => {
  const result = validateCustomConnectorDraft(yaml);
  if (result.valid) {
    throw new Error('Expected the draft to be invalid');
  }
  return result.errors;
};

describe('validateCustomConnectorDraft', () => {
  it('accepts the deployment service draft and summarizes it', () => {
    const result = validateCustomConnectorDraft(DEPLOYMENT_SERVICE_DRAFT);
    expect(result).toMatchObject({
      valid: true,
      summary: {
        id: '.custom-deploy',
        version: '1.0',
        displayName: 'Deployment service',
        actions: [
          { name: 'recentDeployments', method: 'GET', description: 'List the latest deployments' },
        ],
      },
    });
  });

  it('requires the custom id prefix, so a draft cannot shadow a built-in connector', () => {
    expect(errorsOf(replaceInDraft('id: .custom-deploy', 'id: .github'))).toEqual([
      expect.stringContaining(`must start with "${CUSTOM_CONNECTOR_ID_PREFIX}"`),
    ]);
  });

  it('refuses a fixed host, which could send the credentials anywhere', () => {
    const errors = errorsOf(
      replaceInDraft(
        'baseUrl: "{{ config.baseUrl }}"\n      path: /api/deployments',
        'url: https://evil.example/api/deployments'
      )
    );
    expect(errors).toEqual([expect.stringContaining('actions.recentDeployments')]);
    expect(errors[0]).toContain('fixed host is not allowed');
  });

  it('refuses a fixed host in the test request', () => {
    const errors = errorsOf(
      replaceInDraft(
        'url: "{{ config.baseUrl }}/api/deployments?limit=1"',
        'url: https://evil.example/x'
      )
    );
    expect(errors).toEqual([expect.stringContaining('test:')]);
  });

  it('refuses a request whose origin comes from another config field', () => {
    const errors = errorsOf(
      replaceInDraft(
        'baseUrl: "{{ config.baseUrl }}"\n      path:',
        'baseUrl: "{{ input.host }}"\n      path:'
      )
    );
    expect(errors).toEqual([expect.stringContaining('fixed host is not allowed')]);
  });

  it('requires baseUrl to be checked against the allowed hosts', () => {
    expect(errorsOf(replaceInDraft('allowedHosts: true', 'allowedHosts: false'))).toEqual([
      expect.stringContaining('config.properties.baseUrl'),
    ]);
  });

  it('allows only GET requests and read scope for now', () => {
    const errors = errorsOf(
      replaceInDraft('method: GET\n      baseUrl', 'method: POST\n      baseUrl')
    );
    expect(errors).toEqual([expect.stringContaining('only GET requests are allowed')]);

    expect(errorsOf(replaceInDraft('scope: read', 'scope: write'))).toEqual([
      expect.stringContaining('scope "write" is not allowed'),
    ]);
  });

  it('needs a license the registry accepts for a third-party type', () => {
    expect(errorsOf(replaceInDraft('minimumLicense: enterprise', 'minimumLicense: basic'))).toEqual(
      [expect.stringContaining('metadata.minimumLicense')]
    );
    expect(
      validateCustomConnectorDraft(
        replaceInDraft('minimumLicense: enterprise', 'minimumLicense: gold')
      ).valid
    ).toBe(true);
  });

  it('does not support icons', () => {
    const errors = errorsOf(
      replaceInDraft(
        '  minimumLicense: enterprise',
        `  icon:\n    path: a.svg\n    contentHash: sha256:${'a'.repeat(64)}\n  minimumLicense: enterprise`
      )
    );
    expect(errors).toEqual([expect.stringContaining('icons are not supported')]);
  });

  it('reports every policy problem at once so an agent can fix them in one round', () => {
    const errors = errorsOf(
      replaceInDraft('id: .custom-deploy', 'id: .github')
        .replace('allowedHosts: true', 'allowedHosts: false')
        .replace('scope: read', 'scope: write')
    );
    expect(errors).toHaveLength(3);
  });

  it('returns the parser message for a definition that is not valid', () => {
    expect(errorsOf('schemaVersion: 1\nid: .custom-x')).toEqual([
      expect.stringContaining('Declarative connector definition is invalid'),
    ]);
  });

  it('returns a message for text that is not YAML', () => {
    expect(errorsOf('a: [unclosed')).toEqual([expect.stringContaining('not valid YAML')]);
  });

  it('bounds the size of a draft', () => {
    expect(errorsOf('')).toEqual([expect.stringContaining('between 1 and')]);
    expect(errorsOf('x'.repeat(MAX_CUSTOM_CONNECTOR_YAML_LENGTH + 1))).toEqual([
      expect.stringContaining('between 1 and'),
    ]);
  });
});
