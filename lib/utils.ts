import { z } from 'zod';

import type { Contribution } from './types.js';

// Sources loop backwards in time until they reach the stop date. An unparseable
// date (e.g. '2025-13-01') makes every comparison false, so they never stop.
export function dateSchema(field: string) {
  return z
    .string()
    .refine((value) => !Number.isNaN(new Date(value).getTime()), {
      message: `${field} must be a valid date`,
    });
}

export const stopDateSchema = dateSchema('stopDate');

// Compiles the value into a case-insensitive regular expression.
export function regexSchema(field: string) {
  return z.string().transform((value, ctx) => {
    try {
      return new RegExp(value, 'i');
    } catch {
      ctx.issues.push({
        code: 'custom',
        message: `${field} must be a valid regular expression`,
        input: value,
      });
      return z.NEVER;
    }
  });
}

export function urlSchema(field: string) {
  return z.url().refine((value) => !value.endsWith('/'), {
    message: `${field} must not end with a trailing slash`,
  });
}

export const baseUrlSchema = urlSchema('baseUrl');

export function sourceSchema<
  T extends z.ZodObject<{ enabled: z.ZodLiteral<true> }>,
>(enabledSchema: T) {
  return z
    .looseObject({ enabled: z.boolean() })
    .pipe(
      z.discriminatedUnion('enabled', [
        z.looseObject({ enabled: z.literal(false) }),
        enabledSchema,
      ])
    );
}

type EnabledOf<T> = Extract<T, { enabled: true }>;

export function isEnabled<T extends { enabled: boolean }>(
  config: T
): config is EnabledOf<T> {
  return config.enabled;
}

export function isSourceEnabled(
  value: { enabled: boolean } | { enabled: boolean }[] | undefined
): boolean {
  if (Array.isArray(value)) {
    return value.some(isEnabled);
  }

  return Boolean(value?.enabled);
}

// Allows configuring a source multiple times, e.g. for different servers, each
// instance with its own account and tag rules. Stored contributions are
// assigned to their instance by their link (see findInstanceByLink), so the
// URLs returned by `getLinkPrefixes` must not be shared between instances.
export function instancesSchema<S extends z.ZodType<{ enabled: boolean }>>(
  instanceSchema: S,
  getLinkPrefixes: (instance: EnabledOf<z.output<S>>) => string[]
) {
  return z.array(instanceSchema).refine(
    (instances) => {
      const prefixes = instances.filter(isEnabled).flatMap(getLinkPrefixes);
      return new Set(prefixes).size === prefixes.length;
    },
    {
      message:
        'Every enabled instance needs its own URLs, so that saved contributions can be assigned to it.',
    }
  );
}

// Returns the enabled instance whose URL the link starts with. The most
// specific URL wins, in case one instance's URL is a prefix of another's.
export function findInstanceByLink<T extends { enabled: boolean }>(
  instances: T[],
  getLinkPrefixes: (instance: EnabledOf<T>) => string[],
  link: string
): EnabledOf<T> | undefined {
  let match: EnabledOf<T> | undefined;
  let matchLength = -1;
  for (const instance of instances.filter(isEnabled)) {
    for (const prefix of getLinkPrefixes(instance)) {
      if (link.startsWith(`${prefix}/`) && prefix.length > matchLength) {
        match = instance;
        matchLength = prefix.length;
      }
    }
  }

  return match;
}

export function getPadded(number: number): string {
  if (number < 10) {
    return `0${number}`;
  }

  return `${number}`;
}

// Existing contributions are not guaranteed to be sorted (they can be passed
// in by the caller), so we look for the newest entry instead of the first one.
// Entries with an unparseable date are skipped: once one became "latest",
// every comparison against it would be false and no new contributions would
// ever be fetched.
export function findLatest<T extends Pick<Contribution, 'createdAt'>>(
  contributions: T[],
  predicate: (contribution: T) => boolean
): T | undefined {
  return contributions
    .filter(predicate)
    .reduce<T | undefined>((latest, contribution) => {
      const time = new Date(contribution.createdAt).getTime();
      if (Number.isNaN(time)) {
        return latest;
      }

      if (!latest || time > new Date(latest.createdAt).getTime()) {
        return contribution;
      }

      return latest;
    }, undefined);
}

// Returns the creation date of the newest stored contribution of `category`,
// or the stop date if there is none. Regular runs only fetch contributions
// newer than this.
export function getLatestCreationDate(
  existingContributions: Contribution[],
  category: string,
  stopDate: string
): Date {
  const latest = findLatest(
    existingContributions,
    (contribution) => contribution.source === category
  );
  return new Date(latest ? latest.createdAt : stopDate);
}
