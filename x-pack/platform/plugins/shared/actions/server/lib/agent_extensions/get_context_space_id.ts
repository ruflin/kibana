/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { DEFAULT_SPACE_ID } from '@kbn/core-spaces-common';
import type { ActionsClientContext } from '../../actions_client';

/** The space a client works in: an explicit one, else the one of the request, else the default. */
export const getContextSpaceId = ({
  spaceId,
  spaces,
  request,
}: Pick<ActionsClientContext, 'spaceId' | 'spaces' | 'request'>): string =>
  spaceId ?? spaces?.getSpaceId(request) ?? DEFAULT_SPACE_ID;
