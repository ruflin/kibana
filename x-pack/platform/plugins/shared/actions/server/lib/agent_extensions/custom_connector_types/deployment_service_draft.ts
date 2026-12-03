/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

/** The in-house deployment service of the proposal's example, as an agent would draft it. */
export const DEPLOYMENT_SERVICE_DRAFT = `
schemaVersion: 1
id: .custom-deploy
version: "1.0"
metadata:
  displayName: Deployment service
  description: Recent deployments of the in-house deployment service
  minimumLicense: enterprise
  supportedFeatureIds:
    - agentBuilder
config:
  type: object
  additionalProperties: false
  required:
    - baseUrl
  properties:
    baseUrl:
      type: string
      format: uri
      meta:
        label: Base URL
        validate:
          allowedHosts: true
auth:
  types:
    - bearer
actions:
  recentDeployments:
    description: List the latest deployments
    isTool: true
    scope: read
    input:
      type: object
      additionalProperties: false
      properties:
        limit:
          type: integer
          minimum: 1
          maximum: 100
    request:
      method: GET
      baseUrl: "{{ config.baseUrl }}"
      path: /api/deployments
      query:
        limit: "{{ input.limit }}"
test:
  description: Reads one deployment
  request:
    method: GET
    url: "{{ config.baseUrl }}/api/deployments?limit=1"
`;
