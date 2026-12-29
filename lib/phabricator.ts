import Debug from 'debug';
import { setTimeout as sleep } from 'timers/promises';
import { z } from 'zod';

import { assertOk, FETCH_TIMEOUT, USER_AGENT } from './http.js';
import { tagRuleSchema } from './tags.js';
import type { Contribution, FetchedContribution } from './types.js';
import {
  baseUrlSchema,
  findInstanceByLink,
  getLatestCreationDate,
  instancesSchema,
  isEnabled,
  sourceSchema,
  stopDateSchema,
} from './utils.js';

const debug = Debug('contributions:phabricator');

const PHABRICATOR_REVISION_CREATED_CATEGORY = 'phabricator-revisions-created';
const PHABRICATOR_REVISION_UPDATED_CATEGORY = 'phabricator-revisions-updated';

export const CATEGORIES = [
  PHABRICATOR_REVISION_CREATED_CATEGORY,
  PHABRICATOR_REVISION_UPDATED_CATEGORY,
];

const TYPE_CREATED_REVISION = 'Created a Revision';
const TYPE_UPDATED_REVISION = 'Updated a Revision';

const RESULTS_PER_PAGE = 100;
const ONE_DAY_IN_MS = 1000 * 60 * 60 * 24;

export const phabricatorInstanceSchema = sourceSchema(
  z
    .strictObject({
      enabled: z.literal(true),
      baseUrl: baseUrlSchema,
      username: z.string().min(1),
      tokenEnvVar: z.string().min(1).default('PHABRICATOR_TOKEN'),
      stopDate: stopDateSchema,
      revisionsCreatedEnabled: z.boolean().default(true),
      revisionsUpdatedEnabled: z.boolean().default(true),
      types: z
        .strictObject({
          createdRevision: z.string().optional(),
          updatedRevision: z.string().optional(),
        })
        .optional(),
      delayMsPerRequest: z.number().nonnegative().default(500),
      tagRules: z.array(tagRuleSchema).optional(),
    })
    .refine(
      (phabricator) =>
        phabricator.revisionsCreatedEnabled ||
        phabricator.revisionsUpdatedEnabled,
      {
        message:
          'At least one of revisionsCreatedEnabled or revisionsUpdatedEnabled must be true. Set enabled to false to disable this Phabricator instance.',
      }
    )
);

type PhabricatorInstanceConfig = z.output<typeof phabricatorInstanceSchema>;
export type EnabledPhabricatorInstanceConfig = Extract<
  PhabricatorInstanceConfig,
  { enabled: true }
>;

function getLinkPrefixes(instance: EnabledPhabricatorInstanceConfig): string[] {
  return [instance.baseUrl];
}

export const phabricatorSchema = instancesSchema(
  phabricatorInstanceSchema,
  getLinkPrefixes
);

export type PhabricatorConfig = z.output<typeof phabricatorSchema>;

type ConduitCall = <T>(
  method: string,
  params: Record<string, string>
) => Promise<T>;

interface Context extends EnabledPhabricatorInstanceConfig {
  call: ConduitCall;
}

interface ConduitResponse<T> {
  result: T;
  error_code: string | null;
  error_info: string | null;
}

interface ConduitSearchResult<T> {
  data: T[];
  cursor?: {
    after: string | null;
  };
}

interface PhabricatorUser {
  phid: string;
}

interface PhabricatorRevision {
  id: number;
  phid: string;
  fields: {
    title: string;
    uri?: string;
    dateCreated: number;
    dateModified: number;
  };
}

interface PhabricatorTransaction {
  id: number;
  phid: string;
  authorPHID: string;
  type: string;
  dateCreated: number;
}

export async function gather(
  { phabricator }: { phabricator?: PhabricatorConfig },
  existingContributions: Contribution[] = []
): Promise<FetchedContribution[]> {
  const instances = (phabricator ?? []).filter(isEnabled);
  if (instances.length === 0) {
    debug('Phabricator source not enabled, skipping');
    return [];
  }

  const contributions: FetchedContribution[] = [];
  for (const instance of instances) {
    const token = process.env[instance.tokenEnvVar];
    if (!token) {
      throw new Error(
        `${instance.tokenEnvVar} environment variable is required when the Phabricator source is enabled for ${instance.baseUrl}.`
      );
    }

    debug(`Gathering contributions from ${instance.baseUrl}`);
    const storedContributions = existingContributions.filter(
      (contribution) => findInstance(instances, contribution) === instance
    );
    contributions.push(
      ...(await gatherInstance(instance, token, storedContributions))
    );
  }

  debug('Finished gathering contributions');
  return contributions;
}

export function findInstance(
  instances: PhabricatorConfig,
  contribution: Pick<Contribution, 'link' | 'source'>
): EnabledPhabricatorInstanceConfig | undefined {
  if (!CATEGORIES.includes(contribution.source)) {
    return undefined;
  }

  return findInstanceByLink(instances, getLinkPrefixes, contribution.link);
}

async function gatherInstance(
  instance: EnabledPhabricatorInstanceConfig,
  token: string,
  existingContributions: Contribution[]
): Promise<FetchedContribution[]> {
  const latestCreationDate = (category: string) =>
    getLatestCreationDate(existingContributions, category, instance.stopDate);

  const context: Context = {
    ...instance,
    call: createConduitCaller(
      instance.baseUrl,
      token,
      instance.delayMsPerRequest
    ),
  };

  const userPhid = await getUserPhid(context);
  const latestCreated = latestCreationDate(
    PHABRICATOR_REVISION_CREATED_CATEGORY
  );
  const latestUpdated = latestCreationDate(
    PHABRICATOR_REVISION_UPDATED_CATEGORY
  );
  const modifiedStart = getQueryStart(instance.stopDate, [
    [instance.revisionsCreatedEnabled, latestCreated],
    [instance.revisionsUpdatedEnabled, latestUpdated],
  ]);

  const revisions = await getAllRevisions(context, userPhid, modifiedStart);
  const contributions: FetchedContribution[] = [];

  for (const revision of revisions) {
    if (instance.revisionsCreatedEnabled) {
      const created = formatRevisionCreated(context, revision);
      if (created.createdAt > latestCreated) {
        contributions.push(created);
      }
    }

    if (
      instance.revisionsUpdatedEnabled &&
      revision.fields.dateModified > revision.fields.dateCreated &&
      new Date(revision.fields.dateModified * 1000) > latestUpdated
    ) {
      const transactions = await getUpdateTransactions(
        context,
        revision.phid,
        latestUpdated
      );
      for (const tx of transactions) {
        if (
          tx.authorPHID === userPhid &&
          tx.type === 'update' &&
          tx.dateCreated > revision.fields.dateCreated &&
          new Date(tx.dateCreated * 1000) > latestUpdated
        ) {
          contributions.push(formatRevisionUpdated(context, revision, tx));
        }
      }
    }
  }

  return contributions;
}

function getQueryStart(
  stopDate: string,
  categories: [enabled: boolean, latest: Date][]
): Date {
  const stop = new Date(stopDate);
  const enabledDates = categories
    .filter(([enabled]) => enabled)
    .map(([, latest]) => latest);
  if (enabledDates.length === 0) {
    return stop;
  }

  const oldest = enabledDates.reduce((min, cur) => (cur < min ? cur : min));
  const buffered = new Date(oldest.getTime() - ONE_DAY_IN_MS);
  return buffered > stop ? buffered : stop;
}

function createConduitCaller(
  baseUrl: string,
  token: string,
  delayMsPerRequest: number
): ConduitCall {
  let isFirstRequest = true;
  return async <T>(
    method: string,
    params: Record<string, string>
  ): Promise<T> => {
    if (!isFirstRequest && delayMsPerRequest !== 0) {
      await sleep(delayMsPerRequest);
    }
    isFirstRequest = false;

    const url = `${baseUrl}/api/${method}`;
    debug(`Calling Conduit method ${method} on ${baseUrl}`);
    const body = new URLSearchParams({
      'api.token': token,
      ...params,
    });
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
    assertOk(response, 'Phabricator', url);

    const payload = (await response.json()) as ConduitResponse<T>;
    if (payload.error_code) {
      throw new Error(
        `Phabricator API ${method} failed (${payload.error_code}): ${payload.error_info ?? 'unknown error'}`
      );
    }

    return payload.result;
  };
}

async function getUserPhid(context: Context): Promise<string> {
  const result = await context.call<ConduitSearchResult<PhabricatorUser>>(
    'user.search',
    { 'constraints[usernames][0]': context.username }
  );
  const user = result.data[0];
  if (!user) {
    throw new Error(
      `Phabricator user "${context.username}" not found on ${context.baseUrl}`
    );
  }

  return user.phid;
}

async function getAllRevisions(
  context: Context,
  userPhid: string,
  modifiedStart: Date
): Promise<PhabricatorRevision[]> {
  const allRevisions: PhabricatorRevision[] = [];
  const modifiedStartSec = Math.max(
    0,
    Math.floor(modifiedStart.getTime() / 1000)
  );
  let after: string | null = null;
  const seenCursors = new Set<string>();

  while (true) {
    const params: Record<string, string> = {
      'constraints[authorPHIDs][0]': userPhid,
      'constraints[modifiedStart]': `${modifiedStartSec}`,
      order: 'updated',
      limit: `${RESULTS_PER_PAGE}`,
    };
    if (after) {
      params.after = after;
    }

    const page = await context.call<ConduitSearchResult<PhabricatorRevision>>(
      'differential.revision.search',
      params
    );
    allRevisions.push(...page.data);

    const nextCursor = page.cursor?.after ?? null;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      debug('We are done!');
      break;
    }
    seenCursors.add(nextCursor);
    after = nextCursor;
  }

  return allRevisions;
}

async function getUpdateTransactions(
  context: Context,
  revisionPhid: string,
  latestUpdated: Date
): Promise<PhabricatorTransaction[]> {
  const allTransactions: PhabricatorTransaction[] = [];
  let after: string | null = null;
  const seenCursors = new Set<string>();

  while (true) {
    const params: Record<string, string> = {
      objectIdentifier: revisionPhid,
      limit: `${RESULTS_PER_PAGE}`,
    };
    if (after) {
      params.after = after;
    }

    const page = await context.call<
      ConduitSearchResult<PhabricatorTransaction>
    >('transaction.search', params);
    allTransactions.push(...page.data);

    const lastTx = page.data.at(-1);
    if (lastTx && new Date(lastTx.dateCreated * 1000) <= latestUpdated) {
      break;
    }

    const nextCursor = page.cursor?.after ?? null;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    after = nextCursor;
  }

  return allTransactions;
}

function getRevisionLink(
  baseUrl: string,
  revision: PhabricatorRevision
): string {
  return revision.fields.uri || `${baseUrl}/D${revision.id}`;
}

function formatRevisionCreated(
  { baseUrl, types }: Context,
  revision: PhabricatorRevision
): FetchedContribution {
  return {
    createdAt: new Date(revision.fields.dateCreated * 1000),
    description: revision.fields.title,
    link: getRevisionLink(baseUrl, revision),
    type: types?.createdRevision || TYPE_CREATED_REVISION,
    source: PHABRICATOR_REVISION_CREATED_CATEGORY,
  };
}

function formatRevisionUpdated(
  { baseUrl, types }: Context,
  revision: PhabricatorRevision,
  tx: PhabricatorTransaction
): FetchedContribution {
  return {
    createdAt: new Date(tx.dateCreated * 1000),
    description: revision.fields.title,
    link: `${getRevisionLink(baseUrl, revision)}#${tx.id}`,
    type: types?.updatedRevision || TYPE_UPDATED_REVISION,
    source: PHABRICATOR_REVISION_UPDATED_CATEGORY,
  };
}
