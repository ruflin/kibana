/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { createConnectorAgentSettingsService } from './connector_agent_settings_service';
import type {
  ConnectorAgentSettingsInput,
  ConnectorAgentSettingsStorage,
  StoredConnectorAgentSettings,
} from './types';
import { MAX_MEMORY_LENGTH, MAX_USER_CONTEXT_LENGTH } from './types';

/** An in-memory storage with the same version check as the Elasticsearch one. */
const createFakeStorage = () => {
  const docs = new Map<string, { settings: StoredConnectorAgentSettings; seqNo: number }>();
  const key = (spaceId: string, connectorId: string) => `${spaceId}:${connectorId}`;
  let beforeNextPut: (() => Promise<unknown>) | undefined;

  const storage: ConnectorAgentSettingsStorage = {
    get: async (spaceId, connectorId) => {
      const doc = docs.get(key(spaceId, connectorId));
      return doc && { settings: doc.settings, seqNo: doc.seqNo, primaryTerm: 1 };
    },
    put: async (settings, expected) => {
      const hook = beforeNextPut;
      beforeNextPut = undefined;
      await hook?.();
      const id = key(settings.spaceId, settings.connectorId);
      const current = docs.get(id);
      if (expected ? current?.seqNo !== expected.seqNo : current !== undefined) {
        return { saved: false };
      }
      docs.set(id, { settings, seqNo: (current?.seqNo ?? 0) + 1 });
      return { saved: true };
    },
    remove: async (spaceId, connectorId) => {
      docs.delete(key(spaceId, connectorId));
    },
  };
  return {
    storage,
    docs,
    runBeforeNextPut: (callback: () => Promise<unknown>) => {
      beforeNextPut = callback;
    },
  };
};

const input: ConnectorAgentSettingsInput = {
  directApiAccess: true,
  accessMode: 'rules',
  accessRules: [{ effect: 'allow', url: 'https://deploy.internal/api/*', methods: ['GET'] }],
  learning: true,
  userContext: 'Deployment service of team A.',
};

const setup = () => {
  const fake = createFakeStorage();
  const service = createConnectorAgentSettingsService({
    storage: fake.storage,
    now: () => '2026-12-03T10:00:00.000Z',
  });
  return { ...fake, service };
};

describe('ConnectorAgentSettingsService', () => {
  describe('get', () => {
    it('returns the pre-settings sandbox behavior for a connector without settings', async () => {
      const { service } = setup();
      expect(await service.get('default', 'c1')).toEqual({
        connectorId: 'c1',
        directApiAccess: true,
        accessMode: 'allow_all',
        accessRules: [],
        learning: false,
        userContext: '',
        memory: '',
      });
    });

    it('does not leak the space or the updater', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input, 'jane');
      expect(await service.get('default', 'c1')).not.toHaveProperty('spaceId');
      expect(await service.get('default', 'c1')).not.toHaveProperty('updatedBy');
    });

    it('keeps settings per space', async () => {
      const { service } = setup();
      await service.update('space-a', 'c1', input);
      expect((await service.get('space-b', 'c1')).learning).toBe(false);
    });
  });

  describe('update', () => {
    it('stores what the user sets and keeps memory and the pending proposal', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      await service.writeMemory('default', 'c1', 'GET /api/deployments works');
      await service.proposeUserContext('default', 'c1', { text: 'new context' });

      const updated = await service.update('default', 'c1', { ...input, userContext: 'edited' });

      expect(updated).toMatchObject({
        userContext: 'edited',
        memory: 'GET /api/deployments works',
        pendingUserContext: { text: 'new context' },
      });
    });

    it('rejects an invalid access rule', async () => {
      const { service } = setup();
      await expect(
        service.update('default', 'c1', {
          ...input,
          accessRules: [{ effect: 'allow', url: 'ftp://x', methods: ['GET'] }],
        })
      ).rejects.toThrow('access rule 1');
    });

    it('rejects rules mode with direct access and no allow rule', async () => {
      const { service } = setup();
      await expect(
        service.update('default', 'c1', {
          ...input,
          accessRules: [{ effect: 'deny', url: '*', methods: ['GET'] }],
        })
      ).rejects.toThrow('at least one allow rule');
    });

    it('accepts rules mode without an allow rule when direct access is off', async () => {
      const { service } = setup();
      await expect(
        service.update('default', 'c1', { ...input, directApiAccess: false, accessRules: [] })
      ).resolves.toMatchObject({ directApiAccess: false });
    });

    it('bounds the user context', async () => {
      const { service } = setup();
      await expect(
        service.update('default', 'c1', {
          ...input,
          userContext: 'x'.repeat(MAX_USER_CONTEXT_LENGTH + 1),
        })
      ).rejects.toThrow('at most');
    });
  });

  describe('memory', () => {
    it('is written only with learning on', async () => {
      const { service } = setup();
      await service.update('default', 'c1', { ...input, learning: false });
      await expect(service.writeMemory('default', 'c1', 'x')).rejects.toThrow('Learning is off');

      await service.update('default', 'c1', input);
      expect(await service.writeMemory('default', 'c1', 'x')).toMatchObject({
        memory: 'x',
        memoryUpdatedAt: '2026-12-03T10:00:00.000Z',
      });
    });

    it('is not writable for a connector without settings, which defaults to learning off', async () => {
      const { service } = setup();
      await expect(service.writeMemory('default', 'c1', 'x')).rejects.toThrow('Learning is off');
    });

    it('is bounded', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      await expect(
        service.writeMemory('default', 'c1', 'x'.repeat(MAX_MEMORY_LENGTH + 1))
      ).rejects.toThrow('at most');
    });

    it('survives a user edit that happens while the agent writes', async () => {
      const { service, runBeforeNextPut } = setup();
      await service.update('default', 'c1', input);

      // The user saves between the agent's read and write, so the agent's first write conflicts.
      runBeforeNextPut(() =>
        service.update('default', 'c1', { ...input, userContext: 'edited by user' })
      );
      await service.writeMemory('default', 'c1', 'learned');

      expect(await service.get('default', 'c1')).toMatchObject({
        memory: 'learned',
        userContext: 'edited by user',
      });
    });

    it('gives up with a conflict when the settings keep changing', async () => {
      const { storage } = createFakeStorage();
      const service = createConnectorAgentSettingsService({
        storage: { ...storage, put: async () => ({ saved: false }) },
      });
      await expect(service.update('default', 'c1', input)).rejects.toThrow('keep changing');
    });
  });

  describe('user context proposal', () => {
    it('applies an approved proposal and clears it', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      await service.proposeUserContext('default', 'c1', { text: 'proposed', reason: 'seen twice' });

      const approved = await service.resolveUserContextProposal('default', 'c1', 'approve', 'jane');

      expect(approved.userContext).toBe('proposed');
      expect(approved.pendingUserContext).toBeUndefined();
    });

    it('drops a rejected proposal and keeps the user context', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      await service.proposeUserContext('default', 'c1', { text: 'proposed' });

      const rejected = await service.resolveUserContextProposal('default', 'c1', 'reject');

      expect(rejected.userContext).toBe(input.userContext);
      expect(rejected.pendingUserContext).toBeUndefined();
    });

    it('is proposed only with learning on', async () => {
      const { service } = setup();
      await service.update('default', 'c1', { ...input, learning: false });
      await expect(
        service.proposeUserContext('default', 'c1', { text: 'proposed' })
      ).rejects.toThrow('Learning is off');
    });

    it('cannot be resolved when none is pending', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      await expect(service.resolveUserContextProposal('default', 'c1', 'approve')).rejects.toThrow(
        'no pending'
      );
    });

    it('never changes the user context by itself', async () => {
      const { service } = setup();
      await service.update('default', 'c1', input);
      const proposed = await service.proposeUserContext('default', 'c1', { text: 'proposed' });
      expect(proposed.userContext).toBe(input.userContext);
    });
  });

  it('removes the settings with the connector', async () => {
    const { service, docs } = setup();
    await service.update('default', 'c1', input);
    await service.remove('default', 'c1');
    expect(docs.size).toBe(0);
  });
});
