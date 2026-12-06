import { expect, test } from 'vitest';
import { z } from 'zod';

import {
  baseUrlSchema,
  dateSchema,
  findInstanceByLink,
  findLatest,
  getLatestCreationDate,
  getPadded,
  instancesSchema,
  isSourceEnabled,
  regexSchema,
  sourceSchema,
  stopDateSchema,
  urlSchema,
} from './utils.js';

test('should pad number below 10', () => {
  const padded = getPadded(8);
  expect(padded).toBe('08');
});

test('should not pad 10', () => {
  const padded = getPadded(10);
  expect(padded).toBe('10');
});

test('should not pad 11', () => {
  const padded = getPadded(11);
  expect(padded).toBe('11');
});

test('should find latest matching contribution regardless of order', () => {
  const contributions = [
    { source: 'a', createdAt: '2022-01-01T00:00:00Z' },
    { source: 'a', createdAt: '2023-01-01T00:00:00Z' },
    { source: 'b', createdAt: '2024-01-01T00:00:00Z' },
    { source: 'a', createdAt: new Date('2022-06-01T00:00:00Z') },
  ];
  const latest = findLatest(contributions, (c) => c.source === 'a');
  expect(latest).toBe(contributions[1]);
});

test('should skip contributions with an invalid date', () => {
  // Saved contributions are not validated, so createdAt might be missing.
  const contributions = [
    { source: 'a', createdAt: 'not a date' },
    { source: 'a' },
    { source: 'a', createdAt: '2023-01-01T00:00:00Z' },
    { source: 'a', createdAt: new Date(NaN) },
  ] as { source: string; createdAt: Date | string }[];
  const latest = findLatest(contributions, (c) => c.source === 'a');
  expect(latest).toBe(contributions[2]);
});

test('should return undefined if only invalid dates match', () => {
  const latest = findLatest(
    [{ source: 'a', createdAt: 'not a date' }],
    (c) => c.source === 'a'
  );
  expect(latest).toBeUndefined();
});

test('should return undefined if no contribution matches', () => {
  const latest = findLatest(
    [{ source: 'a' }] as { source: string; createdAt: string }[],
    (c) => c.source === 'b'
  );
  expect(latest).toBeUndefined();
});

test('should accept a parseable stopDate', () => {
  expect(stopDateSchema.safeParse('2021-11-01').success).toBe(true);
});

test('should reject an unparseable stopDate', () => {
  expect(stopDateSchema.safeParse('2025-13-01').success).toBe(false);
  expect(stopDateSchema.safeParse('not a date').success).toBe(false);
});

test('should name the field in date errors', () => {
  expect(() => dateSchema('startDate').parse('nope')).toThrow(
    'startDate must be a valid date'
  );
});

test('should compile a case-insensitive regex', () => {
  const regex = regexSchema('pattern').parse('Mozilla');
  expect(regex.test('https://github.com/mozilla/foo')).toBe(true);
});

test('should reject an invalid regex', () => {
  expect(() => regexSchema('pattern').parse('c++')).toThrow(
    'pattern must be a valid regular expression'
  );
});

test('should accept a baseUrl without trailing slash', () => {
  expect(baseUrlSchema.safeParse('https://bugzilla.mozilla.org').success).toBe(
    true
  );
});

test('should reject a baseUrl with trailing slash', () => {
  expect(baseUrlSchema.safeParse('https://bugzilla.mozilla.org/').success).toBe(
    false
  );
});

test('should reject an empty baseUrl', () => {
  expect(baseUrlSchema.safeParse('').success).toBe(false);
});

test('should reject a baseUrl that is not a URL', () => {
  expect(baseUrlSchema.safeParse('bugzilla.mozilla.org').success).toBe(false);
});

test('should name the field when a URL ends with a trailing slash', () => {
  const result = urlSchema('repositoryBaseUrl').safeParse(
    'https://chromium.googlesource.com/'
  );
  expect(result.error?.issues[0]?.message).toBe(
    'repositoryBaseUrl must not end with a trailing slash'
  );
});

test('getLatestCreationDate - newest stored contribution of the category', () => {
  const contribution = (createdAt: string, source: string) => ({
    createdAt,
    description: '',
    link: '',
    type: '',
    source,
  });
  const contributions = [
    contribution('2022-01-01T00:00:00.000Z', 'a'),
    contribution('2022-03-01T00:00:00.000Z', 'a'),
    contribution('2022-05-01T00:00:00.000Z', 'b'),
  ];
  expect(getLatestCreationDate(contributions, 'a', '2020-01-01')).toEqual(
    new Date('2022-03-01T00:00:00.000Z')
  );
  expect(getLatestCreationDate(contributions, 'c', '2020-01-01')).toEqual(
    new Date('2020-01-01')
  );
});

const testSourceSchema = sourceSchema(
  z.strictObject({ enabled: z.literal(true), username: z.string() })
);

test('should accept a disabled source without other values', () => {
  expect(testSourceSchema.parse({ enabled: false })).toEqual({
    enabled: false,
  });
});

test('should accept a disabled source with incomplete values', () => {
  expect(testSourceSchema.parse({ enabled: false, foo: 1 })).toEqual({
    enabled: false,
    foo: 1,
  });
});

test('should validate an enabled source', () => {
  expect(testSourceSchema.parse({ enabled: true, username: 'user' })).toEqual({
    enabled: true,
    username: 'user',
  });
  expect(testSourceSchema.safeParse({ enabled: true }).success).toBe(false);
});

test('should reject a source without enabled', () => {
  expect(testSourceSchema.safeParse({ username: 'user' }).success).toBe(false);
});

test('should report a field-level error for a missing enabled', () => {
  const result = testSourceSchema.safeParse({ username: 'user' });
  expect(result.error?.issues).toEqual([
    expect.objectContaining({
      path: ['enabled'],
      message: 'Invalid input: expected boolean, received undefined',
    }),
  ]);
});

test('should report a field-level error for a non-boolean enabled', () => {
  const result = testSourceSchema.safeParse({
    enabled: 'true',
    username: 'user',
  });
  expect(result.error?.issues).toEqual([
    expect.objectContaining({
      path: ['enabled'],
      message: 'Invalid input: expected boolean, received string',
    }),
  ]);
});

test('isSourceEnabled - single source config', () => {
  expect(isSourceEnabled(undefined)).toBe(false);
  expect(isSourceEnabled({ enabled: false })).toBe(false);
  expect(isSourceEnabled({ enabled: true })).toBe(true);
});

test('isSourceEnabled - list of instances', () => {
  expect(isSourceEnabled([])).toBe(false);
  expect(isSourceEnabled([{ enabled: false }])).toBe(false);
  expect(isSourceEnabled([{ enabled: false }, { enabled: true }])).toBe(true);
});

const instanceSchema = sourceSchema(
  z.strictObject({ enabled: z.literal(true), baseUrl: baseUrlSchema })
);
const getLinkPrefixes = (instance: { baseUrl: string }) => [instance.baseUrl];

test('instancesSchema - accepts instances with distinct URLs', () => {
  const schema = instancesSchema(instanceSchema, getLinkPrefixes);
  expect(
    schema.parse([
      { enabled: true, baseUrl: 'https://a.example.com' },
      { enabled: true, baseUrl: 'https://b.example.com' },
      { enabled: false },
    ])
  ).toHaveLength(3);
});

test('instancesSchema - validates each instance', () => {
  const schema = instancesSchema(instanceSchema, getLinkPrefixes);
  expect(() => schema.parse([{ enabled: true }])).toThrow();
});

test('instancesSchema - rejects enabled instances sharing a URL', () => {
  const schema = instancesSchema(instanceSchema, getLinkPrefixes);
  const instance = { enabled: true, baseUrl: 'https://a.example.com' };
  expect(() => schema.parse([instance, instance])).toThrow(
    'needs its own URLs'
  );
  expect(() =>
    schema.parse([instance, { ...instance, enabled: false }])
  ).not.toThrow();
});

test('findInstanceByLink - finds the most specific enabled instance', () => {
  const a = { enabled: true as const, baseUrl: 'https://a.example.com' };
  const nested = { enabled: true as const, baseUrl: 'https://a.example.com/x' };
  const disabled = {
    enabled: false as const,
    baseUrl: 'https://d.example.com',
  };
  const instances = [a, nested, disabled];
  const find = (link: string) =>
    findInstanceByLink(instances, getLinkPrefixes, link);

  expect(find('https://a.example.com/c/1')).toBe(a);
  expect(find('https://a.example.com/x/c/1')).toBe(nested);
  expect(find('https://a.example.com.evil.com/c/1')).toBeUndefined();
  expect(find('https://d.example.com/c/1')).toBeUndefined();
  expect(find('')).toBeUndefined();
});
