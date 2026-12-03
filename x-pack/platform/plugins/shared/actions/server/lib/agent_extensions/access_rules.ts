/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

export const ACCESS_RULE_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type AccessRuleMethod = (typeof ACCESS_RULE_METHODS)[number];

export const MAX_ACCESS_RULES = 50;
export const MAX_ACCESS_RULE_URL_LENGTH = 2048;

export type AccessRuleEffect = 'allow' | 'deny';

/**
 * One access rule for direct API access. `url` is `*` or an http(s) URL pattern in which `*`
 * matches any characters, for example `https://deploy.internal/api/deployments/*`.
 */
export interface AccessRule {
  effect: AccessRuleEffect;
  url: string;
  methods: AccessRuleMethod[];
}

export interface AccessDecision {
  allowed: boolean;
  matchedRule?: AccessRule;
  reason: 'allowed_by_rule' | 'denied_by_rule' | 'no_matching_rule' | 'invalid_request';
}

const MATCH_ANY = '*';

const escapeRegExp = (value: string): string => value.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** Splits `scheme://host[:port]/path` into the origin part and the path part (path keeps its slash). */
const splitPattern = (pattern: string): { origin: string; path: string } | undefined => {
  const match = /^(https?):\/\/([^/]*)(\/.*)?$/i.exec(pattern);
  if (!match) {
    return undefined;
  }
  const [, scheme, authority, path = ''] = match;
  return { origin: `${scheme.toLowerCase()}://${authority.toLowerCase()}`, path };
};

/** Returns an error message for an unusable rule, or undefined when the rule is valid. */
export const validateAccessRule = (rule: AccessRule): string | undefined => {
  if (rule.url.length === 0 || rule.url.length > MAX_ACCESS_RULE_URL_LENGTH) {
    return `url must be between 1 and ${MAX_ACCESS_RULE_URL_LENGTH} characters`;
  }
  if (rule.methods.length === 0) {
    return 'methods must list at least one HTTP method';
  }
  if (rule.url === MATCH_ANY) {
    return undefined;
  }
  const parts = splitPattern(rule.url);
  if (!parts) {
    return `url "${rule.url}" must be "*" or start with http:// or https://`;
  }
  if (parts.origin.endsWith('://')) {
    return `url "${rule.url}" has no host`;
  }
  if (parts.origin.includes('@')) {
    return `url "${rule.url}" must not contain credentials`;
  }
  if (/\s/.test(rule.url)) {
    return `url "${rule.url}" must not contain whitespace`;
  }
  return undefined;
};

export const validateAccessRules = (rules: AccessRule[]): string | undefined => {
  if (rules.length > MAX_ACCESS_RULES) {
    return `at most ${MAX_ACCESS_RULES} access rules are allowed`;
  }
  for (const [index, rule] of rules.entries()) {
    const error = validateAccessRule(rule);
    if (error) {
      return `access rule ${index + 1}: ${error}`;
    }
  }
  return undefined;
};

const patternToRegExp = (pattern: string): RegExp => {
  const parts = splitPattern(pattern);
  const source = parts ? `${parts.origin}${parts.path}` : pattern;
  return new RegExp(`^${source.split(MATCH_ANY).map(escapeRegExp).join('.*')}$`);
};

/**
 * The comparable form of a request URL: lower-case scheme and host, dot segments resolved, no
 * query, fragment or default port. Returns undefined for anything that is not a plain http(s) URL.
 */
const normalizeRequestUrl = (rawUrl: string): string | undefined => {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
    return undefined;
  }
  return `${url.protocol}//${url.host}${url.pathname}`;
};

const ruleMatches = (rule: AccessRule, normalizedUrl: string, method: string): boolean =>
  rule.methods.includes(method as AccessRuleMethod) &&
  (rule.url === MATCH_ANY || patternToRegExp(rule.url).test(normalizedUrl));

/**
 * Decides one request. A deny rule always wins over an allow rule, and a request that no rule
 * matches is denied, so the order of the rules never changes the outcome.
 */
export const evaluateAccessRules = ({
  rules,
  url,
  method,
}: {
  rules: AccessRule[];
  url: string;
  method: string;
}): AccessDecision => {
  const normalizedUrl = normalizeRequestUrl(url);
  if (normalizedUrl === undefined) {
    return { allowed: false, reason: 'invalid_request' };
  }
  const upperMethod = method.toUpperCase();
  const matching = rules.filter((rule) => ruleMatches(rule, normalizedUrl, upperMethod));
  const deny = matching.find((rule) => rule.effect === 'deny');
  if (deny) {
    return { allowed: false, matchedRule: deny, reason: 'denied_by_rule' };
  }
  const allow = matching.find((rule) => rule.effect === 'allow');
  if (allow) {
    return { allowed: true, matchedRule: allow, reason: 'allowed_by_rule' };
  }
  return { allowed: false, reason: 'no_matching_rule' };
};

/**
 * The host names the allow rules can reach, or undefined when a rule matches every host (a bare
 * `*` or a wildcard in the host) and the rules cannot narrow the connector's own hosts. The
 * sandbox credential proxy knows hosts only, so this is the part of the rules it can enforce
 * today; paths and methods need a proxy that accepts the rules themselves.
 */
export const getAllowedRuleHosts = (rules: AccessRule[]): Set<string> | undefined => {
  const hosts = new Set<string>();
  for (const rule of rules) {
    if (rule.effect !== 'allow') {
      continue;
    }
    const parts = rule.url === MATCH_ANY ? undefined : splitPattern(rule.url);
    if (!parts) {
      return undefined;
    }
    const authority = parts.origin.slice(parts.origin.indexOf('://') + 3);
    if (authority.includes(MATCH_ANY)) {
      return undefined;
    }
    hosts.add(authority.replace(/:\d+$/, ''));
  }
  return hosts;
};

/** Narrows the connector's sandbox hosts to the hosts the allow rules mention. */
export const narrowHostsByAccessRules = (hosts: string[], rules: AccessRule[]): string[] => {
  const allowed = getAllowedRuleHosts(rules);
  return allowed === undefined ? hosts : hosts.filter((host) => allowed.has(host));
};
