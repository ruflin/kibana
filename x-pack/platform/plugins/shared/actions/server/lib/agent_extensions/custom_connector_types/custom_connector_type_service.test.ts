/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { loggingSystemMock } from '@kbn/core-logging-server-mocks';
import type { CatalogActionType } from '../../connector_catalog/types';
import { createCustomConnectorTypeService } from './custom_connector_type_service';
import type {
  CustomConnectorTypeRecord,
  CustomConnectorTypeRegistry,
  CustomConnectorTypeStorage,
} from './types';
import { DEPLOYMENT_SERVICE_DRAFT } from './deployment_service_draft';

/** An in-memory storage with the same version check as the Elasticsearch one. */
const createFakeStorage = () => {
  const docs = new Map<string, { record: CustomConnectorTypeRecord; seqNo: number }>();
  const storage: CustomConnectorTypeStorage = {
    get: async (connectorId) => {
      const doc = docs.get(connectorId);
      return doc && { record: doc.record, seqNo: doc.seqNo, primaryTerm: 1 };
    },
    put: async (record, expected) => {
      const current = docs.get(record.connectorId);
      if (expected ? current?.seqNo !== expected.seqNo : current !== undefined) {
        return { saved: false };
      }
      docs.set(record.connectorId, { record, seqNo: (current?.seqNo ?? 0) + 1 });
      return { saved: true };
    },
    list: async ({ spaceId, status }) =>
      [...docs.values()]
        .map(({ record }) => record)
        .filter((record) => record.spaceId === spaceId && (!status || record.status === status)),
    listApproved: async () =>
      [...docs.values()].map(({ record }) => record).filter(({ status }) => status === 'approved'),
  };
  return { storage, docs };
};

const createFakeRegistry = () => {
  const types = new Map<string, unknown>();
  const scopes = new Map<string, string>();
  const registry: CustomConnectorTypeRegistry = {
    has: (id) => types.has(id),
    register: (actionType) => {
      types.set((actionType as { id: string }).id, actionType);
    },
    setSpaceScope: (id, spaceId) => {
      scopes.set(id, spaceId);
    },
  };
  return { registry, types, scopes };
};

const buildType = (record: CustomConnectorTypeRecord) =>
  ({
    id: record.connectorId,
    minimumLicenseRequired: 'enterprise',
  }) as unknown as CatalogActionType;

const setup = (shared = createFakeStorage()) => {
  const { registry, types, scopes } = createFakeRegistry();
  const logger = loggingSystemMock.createLogger();
  const service = createCustomConnectorTypeService({
    storage: shared.storage,
    registry,
    buildType,
    logger,
    now: () => '2026-12-03T10:00:00.000Z',
  });
  return { ...shared, service, registry, types, scopes, logger };
};

describe('CustomConnectorTypeService', () => {
  describe('propose', () => {
    it('stores a valid draft as pending and registers nothing', async () => {
      const { service, types } = setup();

      const record = await service.propose({
        spaceId: 'default',
        yaml: DEPLOYMENT_SERVICE_DRAFT,
        proposedBy: 'agent-on-behalf-of-jane',
      });

      expect(record).toMatchObject({
        connectorId: '.custom-deploy',
        version: '1.0',
        spaceId: 'default',
        status: 'pending',
        proposedBy: 'agent-on-behalf-of-jane',
      });
      expect(types.size).toBe(0);
    });

    it('rejects an invalid draft with every problem', async () => {
      const { service, docs } = setup();
      await expect(
        service.propose({
          spaceId: 'default',
          yaml: DEPLOYMENT_SERVICE_DRAFT.replace('id: .custom-deploy', 'id: .github'),
        })
      ).rejects.toThrow('must start with ".custom-"');
      expect(docs.size).toBe(0);
    });

    it('lets the same space replace its pending draft or a rejected one', async () => {
      const { service } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      const replaced = await service.propose({
        spaceId: 'default',
        yaml: DEPLOYMENT_SERVICE_DRAFT.replace('version: "1.0"', 'version: "1.1"'),
      });
      expect(replaced.version).toBe('1.1');

      await service.reject({ spaceId: 'default', connectorId: '.custom-deploy' });
      await expect(
        service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT })
      ).resolves.toMatchObject({ status: 'pending', version: '1.0' });
    });

    it('does not let another space take over an id, and does not say who owns it', async () => {
      const { service } = setup();
      await service.propose({ spaceId: 'space-a', yaml: DEPLOYMENT_SERVICE_DRAFT });

      const error = await service
        .propose({ spaceId: 'space-b', yaml: DEPLOYMENT_SERVICE_DRAFT })
        .catch((e) => e);

      expect(error.output.statusCode).toBe(409);
      expect(error.message).toBe(
        'Connector type ".custom-deploy" is not available, choose another id.'
      );
      expect(error.message).not.toContain('space-a');
    });

    it('refuses an id that is registered from another source', async () => {
      const { service, registry } = setup();
      registry.register({ id: '.custom-deploy' });
      await expect(
        service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT })
      ).rejects.toThrow('not available');
    });

    it('refuses to change an approved type', async () => {
      const { service } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      await service.approve({ spaceId: 'default', connectorId: '.custom-deploy' });

      await expect(
        service.propose({
          spaceId: 'default',
          yaml: DEPLOYMENT_SERVICE_DRAFT.replace('version: "1.0"', 'version: "2.0"'),
        })
      ).rejects.toThrow('under a new id');
    });
  });

  describe('approve', () => {
    it('registers the type scoped to the space of the proposal', async () => {
      const { service, types, scopes } = setup();
      await service.propose({ spaceId: 'space-a', yaml: DEPLOYMENT_SERVICE_DRAFT });

      const approved = await service.approve({
        spaceId: 'space-a',
        connectorId: '.custom-deploy',
        decidedBy: 'jane',
      });

      expect(approved).toMatchObject({
        status: 'approved',
        decidedBy: 'jane',
        decidedAt: '2026-12-03T10:00:00.000Z',
      });
      expect(types.has('.custom-deploy')).toBe(true);
      expect(scopes.get('.custom-deploy')).toBe('space-a');
    });

    it('does not find a draft of another space', async () => {
      const { service, types } = setup();
      await service.propose({ spaceId: 'space-a', yaml: DEPLOYMENT_SERVICE_DRAFT });

      await expect(
        service.approve({ spaceId: 'space-b', connectorId: '.custom-deploy' })
      ).rejects.toThrow('was not found');
      expect(types.size).toBe(0);
    });

    it('decides a draft only once', async () => {
      const { service } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      await service.approve({ spaceId: 'default', connectorId: '.custom-deploy' });

      await expect(
        service.approve({ spaceId: 'default', connectorId: '.custom-deploy' })
      ).rejects.toThrow('is approved');
      await expect(
        service.reject({ spaceId: 'default', connectorId: '.custom-deploy' })
      ).rejects.toThrow('is approved');
    });

    it('checks the stored draft again, so a definition that no longer validates is not approved', async () => {
      const { service, docs, types } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      const stored = docs.get('.custom-deploy')!;
      docs.set('.custom-deploy', {
        ...stored,
        record: {
          ...stored.record,
          yaml: stored.record.yaml.replace('allowedHosts: true', 'allowedHosts: false'),
        },
      });

      await expect(
        service.approve({ spaceId: 'default', connectorId: '.custom-deploy' })
      ).rejects.toThrow('allowed hosts');
      expect(docs.get('.custom-deploy')!.record.status).toBe('pending');
      expect(types.size).toBe(0);
    });

    it('stays pending when the type cannot be built', async () => {
      const shared = createFakeStorage();
      const { registry, types } = createFakeRegistry();
      const service = createCustomConnectorTypeService({
        storage: shared.storage,
        registry,
        buildType: () => {
          throw new Error('no actions');
        },
        logger: loggingSystemMock.createLogger(),
      });
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });

      await expect(
        service.approve({ spaceId: 'default', connectorId: '.custom-deploy' })
      ).rejects.toThrow('cannot be built: no actions');
      expect(shared.docs.get('.custom-deploy')!.record.status).toBe('pending');
      expect(types.size).toBe(0);
    });

    it('does not register the type of a rejected draft', async () => {
      const { service, types } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      const rejected = await service.reject({ spaceId: 'default', connectorId: '.custom-deploy' });
      expect(rejected.status).toBe('rejected');
      expect(types.size).toBe(0);
    });
  });

  describe('registerApproved', () => {
    it('registers on another node the types approved on this one', async () => {
      const first = setup();
      await first.service.propose({ spaceId: 'space-a', yaml: DEPLOYMENT_SERVICE_DRAFT });
      await first.service.approve({ spaceId: 'space-a', connectorId: '.custom-deploy' });

      // The second node shares the storage but has an empty registry.
      const second = setup({ storage: first.storage, docs: first.docs });
      expect(second.types.size).toBe(0);

      expect(await second.service.registerApproved()).toBe(1);
      expect(second.types.has('.custom-deploy')).toBe(true);
      expect(second.scopes.get('.custom-deploy')).toBe('space-a');
      expect(await second.service.registerApproved()).toBe(0);
    });

    it('ignores drafts that are not approved', async () => {
      const { service, types } = setup();
      await service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      expect(await service.registerApproved()).toBe(0);
      expect(types.size).toBe(0);
    });

    it('skips and logs an approved type that can no longer be built, and keeps going', async () => {
      const shared = createFakeStorage();
      const first = setup(shared);
      await first.service.propose({ spaceId: 'default', yaml: DEPLOYMENT_SERVICE_DRAFT });
      await first.service.approve({ spaceId: 'default', connectorId: '.custom-deploy' });
      await first.service.propose({
        spaceId: 'default',
        yaml: DEPLOYMENT_SERVICE_DRAFT.replace('.custom-deploy', '.custom-other'),
      });
      await first.service.approve({ spaceId: 'default', connectorId: '.custom-other' });

      const stored = shared.docs.get('.custom-deploy')!;
      shared.docs.set('.custom-deploy', {
        ...stored,
        record: { ...stored.record, yaml: 'not: a definition' },
      });

      const second = setup(shared);
      expect(await second.service.registerApproved()).toBe(1);
      expect(second.types.has('.custom-other')).toBe(true);
      expect(second.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Skipping approved custom connector type ".custom-deploy"')
      );
    });
  });

  describe('list and validate', () => {
    it('lists only the drafts of the space, optionally by status', async () => {
      const { service } = setup();
      await service.propose({ spaceId: 'space-a', yaml: DEPLOYMENT_SERVICE_DRAFT });
      await service.propose({
        spaceId: 'space-b',
        yaml: DEPLOYMENT_SERVICE_DRAFT.replace('.custom-deploy', '.custom-other'),
      });

      expect((await service.list({ spaceId: 'space-a' })).map((r) => r.connectorId)).toEqual([
        '.custom-deploy',
      ]);
      expect(await service.list({ spaceId: 'space-a', status: 'approved' })).toEqual([]);
    });

    it('validates without storing', () => {
      const { service, docs } = setup();
      expect(service.validate(DEPLOYMENT_SERVICE_DRAFT)).toMatchObject({
        valid: true,
        summary: { id: '.custom-deploy' },
      });
      expect(service.validate('nope')).toMatchObject({ valid: false });
      expect(docs.size).toBe(0);
    });
  });
});
