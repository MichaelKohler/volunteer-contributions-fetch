import { setTimeout as sleep } from 'timers/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { findInstance, gather, phabricatorSchema } from './phabricator.js';
import { mockedFetch } from './test-helpers.js';

vi.mock('timers/promises', () => ({ setTimeout: vi.fn() }));

const BASE_URL = 'https://phabricator.example.com';
const OTHER_BASE_URL = 'https://phabricator.other.com';
const USER_PHID = 'PHID-USER-123';
const OTHER_PHID = 'PHID-USER-999';
const TOKEN = 'api-test-token';

const instance = {
  enabled: true as const,
  baseUrl: BASE_URL,
  username: 'alice',
  tokenEnvVar: 'PHABRICATOR_TOKEN',
  stopDate: '2023-01-01',
  revisionsCreatedEnabled: true,
  revisionsUpdatedEnabled: true,
  delayMsPerRequest: 250,
};

const config = { phabricator: [instance] };

function conduitOk(result: unknown) {
  return {
    ok: true,
    json: vi.fn().mockResolvedValue({
      result,
      error_code: null,
      error_info: null,
    }),
  };
}

function getBodyParams(callIndex: number): URLSearchParams {
  const init = mockedFetch().mock.calls[callIndex]?.[1];
  return init?.body as URLSearchParams;
}

function getCallMethod(callIndex: number): string {
  const url = String(mockedFetch().mock.calls[callIndex]?.[0] ?? '');
  return url.split('/api/')[1] ?? '';
}

beforeEach(() => {
  process.env.PHABRICATOR_TOKEN = TOKEN;
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  delete process.env.PHABRICATOR_TOKEN;
  delete process.env.CUSTOM_PHAB_TOKEN;
  vi.resetAllMocks();
});

test('skips when source is not configured or disabled', async () => {
  expect(await gather({})).toEqual([]);
  expect(await gather({ phabricator: [{ enabled: false }] })).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

test('throws when configured tokenEnvVar is missing', async () => {
  delete process.env.PHABRICATOR_TOKEN;
  await expect(gather(config)).rejects.toThrow('PHABRICATOR_TOKEN');
  expect(fetch).not.toHaveBeenCalled();

  await expect(
    gather({
      phabricator: [{ ...instance, tokenEnvVar: 'CUSTOM_PHAB_TOKEN' }],
    })
  ).rejects.toThrow('CUSTOM_PHAB_TOKEN');
});

test('uses custom tokenEnvVar per instance', async () => {
  process.env.CUSTOM_PHAB_TOKEN = 'custom-secret-token';
  mockedFetch()
    .mockResolvedValueOnce(conduitOk({ data: [{ phid: USER_PHID }] }))
    .mockResolvedValueOnce(conduitOk({ data: [], cursor: { after: null } }));

  const result = await gather({
    phabricator: [{ ...instance, tokenEnvVar: 'CUSTOM_PHAB_TOKEN' }],
  });

  expect(result).toEqual([]);
  expect(getBodyParams(0).get('api.token')).toBe('custom-secret-token');
});

test('fetches created and author-update transactions across pages', async () => {
  const createdTs = Date.parse('2023-05-01T10:00:00Z') / 1000;
  const update1Ts = Date.parse('2023-05-02T11:00:00Z') / 1000;
  const update2Ts = Date.parse('2023-05-03T12:00:00Z') / 1000;
  const commentTs = Date.parse('2023-05-04T09:00:00Z') / 1000;
  const page2CreatedTs = Date.parse('2023-04-10T08:00:00Z') / 1000;

  mockedFetch()
    .mockResolvedValueOnce(conduitOk({ data: [{ phid: USER_PHID }] }))
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 42,
            phid: 'PHID-DREV-42',
            fields: {
              title: 'Bug 12345 - Fix widget layout',
              uri: `${BASE_URL}/D42`,
              dateCreated: createdTs,
              dateModified: commentTs,
            },
          },
        ],
        cursor: { after: 'cursor-2' },
      })
    )
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 41,
            phid: 'PHID-DREV-41',
            fields: {
              title: 'Bug 12340 - Initial patch',
              dateCreated: page2CreatedTs,
              dateModified: page2CreatedTs,
            },
          },
        ],
        cursor: { after: null },
      })
    )
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 105,
            phid: 'PHID-XACT-105',
            authorPHID: OTHER_PHID,
            type: 'accept',
            dateCreated: commentTs,
          },
          {
            id: 104,
            phid: 'PHID-XACT-104',
            authorPHID: OTHER_PHID,
            type: 'update',
            dateCreated: commentTs,
          },
          {
            id: 103,
            phid: 'PHID-XACT-103',
            authorPHID: USER_PHID,
            type: 'close',
            dateCreated: commentTs,
          },
          {
            id: 102,
            phid: 'PHID-XACT-102',
            authorPHID: USER_PHID,
            type: 'comment',
            dateCreated: commentTs,
          },
          {
            id: 101,
            phid: 'PHID-XACT-101',
            authorPHID: USER_PHID,
            type: 'update',
            dateCreated: update2Ts,
          },
        ],
        cursor: { after: 'tx-cursor-2' },
      })
    )
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 100,
            phid: 'PHID-XACT-100',
            authorPHID: USER_PHID,
            type: 'update',
            dateCreated: update1Ts,
          },
          {
            id: 99,
            phid: 'PHID-XACT-99',
            authorPHID: USER_PHID,
            type: 'update',
            dateCreated: createdTs,
          },
        ],
        cursor: { after: null },
      })
    );

  const result = await gather(config);

  expect(result).toEqual([
    {
      createdAt: new Date(createdTs * 1000),
      description: 'Bug 12345 - Fix widget layout',
      link: `${BASE_URL}/D42`,
      type: 'Created a Revision',
      source: 'phabricator-revisions-created',
    },
    {
      createdAt: new Date(update2Ts * 1000),
      description: 'Bug 12345 - Fix widget layout',
      link: `${BASE_URL}/D42#101`,
      type: 'Updated a Revision',
      source: 'phabricator-revisions-updated',
    },
    {
      createdAt: new Date(update1Ts * 1000),
      description: 'Bug 12345 - Fix widget layout',
      link: `${BASE_URL}/D42#100`,
      type: 'Updated a Revision',
      source: 'phabricator-revisions-updated',
    },
    {
      createdAt: new Date(page2CreatedTs * 1000),
      description: 'Bug 12340 - Initial patch',
      link: `${BASE_URL}/D41`,
      type: 'Created a Revision',
      source: 'phabricator-revisions-created',
    },
  ]);

  expect(fetch).toHaveBeenCalledTimes(5);
  expect(getCallMethod(0)).toBe('user.search');
  expect(getBodyParams(0).get('api.token')).toBe(TOKEN);
  expect(getBodyParams(0).get('constraints[usernames][0]')).toBe('alice');
  expect(getCallMethod(1)).toBe('differential.revision.search');
  expect(getBodyParams(1).get('order')).toBe('updated');
  expect(getBodyParams(1).get('constraints[authorPHIDs][0]')).toBe(USER_PHID);
  expect(getBodyParams(2).get('after')).toBe('cursor-2');
  expect(getCallMethod(3)).toBe('transaction.search');
  expect(getBodyParams(3).get('objectIdentifier')).toBe('PHID-DREV-42');
  expect(getBodyParams(4).get('after')).toBe('tx-cursor-2');
  expect(sleep).toHaveBeenCalledTimes(4);
  expect(sleep).toHaveBeenCalledWith(250);
});

test('skips transaction.search when revisionsUpdatedEnabled is false or unmodified', async () => {
  const createdTs = Date.parse('2023-05-01T10:00:00Z') / 1000;
  const modifiedTs = Date.parse('2023-05-03T12:00:00Z') / 1000;

  mockedFetch()
    .mockResolvedValueOnce(conduitOk({ data: [{ phid: USER_PHID }] }))
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 50,
            phid: 'PHID-DREV-50',
            fields: {
              title: 'Modified revision',
              dateCreated: createdTs,
              dateModified: modifiedTs,
            },
          },
        ],
        cursor: { after: null },
      })
    );

  const result = await gather({
    phabricator: [{ ...instance, revisionsUpdatedEnabled: false }],
  });

  expect(result).toHaveLength(1);
  expect(result[0]?.source).toBe('phabricator-revisions-created');
  expect(fetch).toHaveBeenCalledTimes(2);
});

test('filters out old entries, stops transaction pagination early, and supports custom types', async () => {
  const existing = [
    {
      createdAt: '2023-05-02T00:00:00.000Z',
      description: 'Older created',
      link: `${BASE_URL}/D10`,
      type: 'Created a Revision',
      source: 'phabricator-revisions-created',
    },
    {
      createdAt: '2023-05-02T00:00:00.000Z',
      description: 'Older updated',
      link: `${BASE_URL}/D10#88`,
      type: 'Updated a Revision',
      source: 'phabricator-revisions-updated',
    },
  ];
  const createdTs = Date.parse('2023-05-01T10:00:00Z') / 1000;
  const oldUpdateTs = Date.parse('2023-05-01T15:00:00Z') / 1000;
  const newUpdateTs = Date.parse('2023-05-04T12:00:00Z') / 1000;

  mockedFetch()
    .mockResolvedValueOnce(conduitOk({ data: [{ phid: USER_PHID }] }))
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 10,
            phid: 'PHID-DREV-10',
            fields: {
              title: 'Existing revision',
              dateCreated: createdTs,
              dateModified: newUpdateTs,
            },
          },
        ],
        cursor: { after: null },
      })
    )
    .mockResolvedValueOnce(
      conduitOk({
        data: [
          {
            id: 90,
            phid: 'PHID-XACT-90',
            authorPHID: USER_PHID,
            type: 'update',
            dateCreated: newUpdateTs,
          },
          {
            id: 88,
            phid: 'PHID-XACT-88',
            authorPHID: USER_PHID,
            type: 'update',
            dateCreated: oldUpdateTs,
          },
        ],
        cursor: { after: 'should-not-follow' },
      })
    );

  const result = await gather(
    {
      phabricator: [
        {
          ...instance,
          types: { updatedRevision: 'Custom Update' },
        },
      ],
    },
    existing
  );

  expect(result).toEqual([
    {
      createdAt: new Date(newUpdateTs * 1000),
      description: 'Existing revision',
      link: `${BASE_URL}/D10#90`,
      type: 'Custom Update',
      source: 'phabricator-revisions-updated',
    },
  ]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('throws when user is not found or Conduit returns an error', async () => {
  mockedFetch().mockResolvedValueOnce(conduitOk({ data: [] }));
  await expect(gather(config)).rejects.toThrow('not found');

  mockedFetch().mockResolvedValueOnce({
    ok: true,
    json: vi.fn().mockResolvedValue({
      result: null,
      error_code: 'ERR-INVALID-AUTH',
      error_info: 'API token invalid',
    }),
  });
  await expect(gather(config)).rejects.toThrow('ERR-INVALID-AUTH');
});

test('throws on non-OK HTTP status', async () => {
  mockedFetch().mockResolvedValueOnce({ ok: false, status: 503 });
  await expect(gather(config)).rejects.toThrow('503');
});

test('schema validates instances, defaults tokenEnvVar, and findInstance matches link prefix', () => {
  expect(() =>
    phabricatorSchema.parse([
      {
        enabled: true,
        baseUrl: BASE_URL,
        username: 'alice',
        stopDate: '2023-01-01',
        revisionsCreatedEnabled: false,
        revisionsUpdatedEnabled: false,
      },
    ])
  ).toThrow();

  const instances = phabricatorSchema.parse([
    {
      enabled: true,
      baseUrl: BASE_URL,
      username: 'alice',
      stopDate: '2023-01-01',
    },
    { ...instance, baseUrl: OTHER_BASE_URL, tokenEnvVar: 'OTHER_PHAB_TOKEN' },
  ]);
  expect(instances[0]).toMatchObject({ tokenEnvVar: 'PHABRICATOR_TOKEN' });
  expect(
    findInstance(instances, {
      source: 'phabricator-revisions-created',
      link: `${OTHER_BASE_URL}/D99`,
    })
  ).toMatchObject({ baseUrl: OTHER_BASE_URL });
  expect(
    findInstance(instances, {
      source: 'github-commit',
      link: `${BASE_URL}/D99`,
    })
  ).toBeUndefined();
});
