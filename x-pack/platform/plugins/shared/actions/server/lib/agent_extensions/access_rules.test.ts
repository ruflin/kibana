/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { AccessRule } from './access_rules';
import {
  evaluateAccessRules,
  getAllowedRuleHosts,
  narrowHostsByAccessRules,
  validateAccessRule,
  validateAccessRules,
} from './access_rules';

const deploymentRules: AccessRule[] = [
  { effect: 'allow', url: 'https://deploy.internal/api/deployments/*', methods: ['GET'] },
  { effect: 'allow', url: 'https://deploy.internal/api/rollbacks', methods: ['GET', 'POST'] },
  {
    effect: 'deny',
    url: 'https://deploy.internal/api/admin/*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  },
];

const decide = (url: string, method: string, rules: AccessRule[] = deploymentRules) =>
  evaluateAccessRules({ rules, url, method });

describe('evaluateAccessRules', () => {
  it('allows a request that matches an allow rule', () => {
    expect(decide('https://deploy.internal/api/deployments/42', 'GET')).toMatchObject({
      allowed: true,
      reason: 'allowed_by_rule',
    });
  });

  it('denies a method the matching rule does not list', () => {
    expect(decide('https://deploy.internal/api/deployments/42', 'DELETE')).toMatchObject({
      allowed: false,
      reason: 'no_matching_rule',
    });
  });

  it('denies a request no rule matches', () => {
    expect(decide('https://deploy.internal/api/inventory', 'GET')).toMatchObject({
      allowed: false,
      reason: 'no_matching_rule',
    });
    expect(decide('https://other.internal/api/deployments/1', 'GET').allowed).toBe(false);
  });

  it('lets a deny rule win over an allow rule regardless of order', () => {
    const rules: AccessRule[] = [
      { effect: 'deny', url: 'https://deploy.internal/api/*', methods: ['GET'] },
      { effect: 'allow', url: 'https://deploy.internal/api/deployments/*', methods: ['GET'] },
    ];
    const reversed = [...rules].reverse();
    for (const ordered of [rules, reversed]) {
      expect(decide('https://deploy.internal/api/deployments/1', 'GET', ordered)).toMatchObject({
        allowed: false,
        reason: 'denied_by_rule',
      });
    }
  });

  it('ignores the query string and fragment', () => {
    expect(decide('https://deploy.internal/api/deployments/42?limit=5#x', 'GET').allowed).toBe(
      true
    );
    expect(decide('https://deploy.internal/api/rollbacks?x=/api/admin/y', 'POST').allowed).toBe(
      true
    );
  });

  it('resolves dot segments so a path cannot escape its prefix', () => {
    expect(decide('https://deploy.internal/api/deployments/../admin/users', 'GET')).toMatchObject({
      allowed: false,
      reason: 'denied_by_rule',
    });
    expect(
      decide('https://deploy.internal/api/deployments/%2e%2e/admin/users', 'GET')
    ).toMatchObject({ allowed: false, reason: 'denied_by_rule' });
  });

  it('matches the host case-insensitively and a default port as no port', () => {
    expect(decide('HTTPS://Deploy.Internal:443/api/deployments/1', 'GET').allowed).toBe(true);
    expect(decide('https://deploy.internal:8443/api/deployments/1', 'GET').allowed).toBe(false);
  });

  it('does not let a host that merely starts with the rule host through', () => {
    expect(decide('https://deploy.internal.evil.com/api/deployments/1', 'GET').allowed).toBe(false);
    expect(decide('https://deploy.internal@evil.com/api/deployments/1', 'GET')).toMatchObject({
      allowed: false,
      reason: 'invalid_request',
    });
  });

  it('rejects requests that are not plain http(s) URLs', () => {
    for (const url of ['not a url', 'file:///etc/passwd', 'ftp://deploy.internal/x', '']) {
      expect(decide(url, 'GET')).toMatchObject({ allowed: false, reason: 'invalid_request' });
    }
  });

  it('treats a bare * rule as allow all for the listed methods', () => {
    const allowAll: AccessRule[] = [{ effect: 'allow', url: '*', methods: ['GET'] }];
    expect(decide('https://anything.example/x', 'GET', allowAll).allowed).toBe(true);
    expect(decide('https://anything.example/x', 'POST', allowAll).allowed).toBe(false);
  });

  it('treats regular expression characters in a rule literally', () => {
    const rules: AccessRule[] = [
      { effect: 'allow', url: 'https://deploy.internal/a+b(c)/*', methods: ['GET'] },
    ];
    expect(decide('https://deploy.internal/a+b(c)/x', 'GET', rules).allowed).toBe(true);
    expect(decide('https://deploy.internal/aab(c)/x', 'GET', rules).allowed).toBe(false);
  });

  it('matches methods case-insensitively on the request side', () => {
    expect(decide('https://deploy.internal/api/deployments/1', 'get').allowed).toBe(true);
  });

  it('denies everything when there are no rules', () => {
    expect(decide('https://deploy.internal/api/deployments/1', 'GET', []).allowed).toBe(false);
  });
});

describe('validateAccessRule', () => {
  it('accepts a bare * and http(s) patterns', () => {
    expect(validateAccessRule({ effect: 'allow', url: '*', methods: ['GET'] })).toBeUndefined();
    expect(
      validateAccessRule({ effect: 'allow', url: 'https://a.example/x/*', methods: ['GET'] })
    ).toBeUndefined();
  });

  it.each([
    ['', 'between 1 and'],
    ['deploy.internal/api', 'must be "*" or start with'],
    ['ftp://deploy.internal/api', 'must be "*" or start with'],
    ['https://', 'has no host'],
    ['https://user:pw@deploy.internal/x', 'credentials'],
    ['https://deploy.internal/a b', 'whitespace'],
  ])('rejects url %p', (url, message) => {
    expect(validateAccessRule({ effect: 'allow', url, methods: ['GET'] })).toContain(message);
  });

  it('rejects a rule without methods', () => {
    expect(validateAccessRule({ effect: 'allow', url: '*', methods: [] })).toContain('methods');
  });

  it('reports which rule is invalid and caps the number of rules', () => {
    expect(
      validateAccessRules([
        { effect: 'allow', url: '*', methods: ['GET'] },
        { effect: 'allow', url: 'nope', methods: ['GET'] },
      ])
    ).toContain('access rule 2');
    expect(
      validateAccessRules(
        Array.from({ length: 51 }, () => ({ effect: 'allow', url: '*', methods: ['GET'] }) as const)
      )
    ).toContain('at most 50');
  });
});

describe('narrowing sandbox hosts', () => {
  it('returns the hosts of the allow rules', () => {
    expect(getAllowedRuleHosts(deploymentRules)).toEqual(new Set(['deploy.internal']));
  });

  it('keeps the connector hosts when a rule can match any host', () => {
    expect(getAllowedRuleHosts([{ effect: 'allow', url: '*', methods: ['GET'] }])).toBeUndefined();
    expect(
      getAllowedRuleHosts([{ effect: 'allow', url: 'https://*.internal/*', methods: ['GET'] }])
    ).toBeUndefined();
  });

  it('narrows to the intersection and drops the port from the rule host', () => {
    const rules: AccessRule[] = [
      { effect: 'allow', url: 'https://deploy.internal:8443/x', methods: ['GET'] },
    ];
    expect(narrowHostsByAccessRules(['deploy.internal', 'other.internal'], rules)).toEqual([
      'deploy.internal',
    ]);
  });

  it('leaves no host when the rules only deny, so the proxy fails closed', () => {
    expect(
      narrowHostsByAccessRules(
        ['deploy.internal'],
        [{ effect: 'deny', url: 'https://deploy.internal/*', methods: ['GET'] }]
      )
    ).toEqual([]);
  });
});
