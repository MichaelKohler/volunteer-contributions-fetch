import Debug from 'debug';
import { setTimeout as sleep } from 'timers/promises';
import { z } from 'zod';

import { requestOk } from './http.js';
import { tagRuleSchema } from './tags.js';
import type { Contribution, FetchedContribution } from './types.js';
import {
  baseUrlSchema,
  findInstanceByLink,
  getLatestCreationDate,
  getPadded,
  instancesSchema,
  isEnabled,
  sourceSchema,
  stopDateSchema,
  urlSchema,
} from './utils.js';

const debug = Debug('contributions:gerrit');

const GERRIT_CHANGE_CREATED_CATEGORY = 'gerrit-changes-created';
const GERRIT_COMMIT_CATEGORY = 'gerrit-commits';
const GERRIT_REVIEW_CATEGORY = 'gerrit-reviews';
const GERRIT_COMMENT_CATEGORY = 'gerrit-comments';

export const CATEGORIES = [
  GERRIT_CHANGE_CREATED_CATEGORY,
  GERRIT_COMMIT_CATEGORY,
  GERRIT_REVIEW_CATEGORY,
  GERRIT_COMMENT_CATEGORY,
];

const TYPE_CREATED_CHANGE = 'Created a Change List';
const TYPE_COMMIT = 'Commit';
const TYPE_COMMENTED = 'Commented on a Change List';
const TYPE_APPROVED = 'Approved a Change List';
const TYPE_CHANGES_REQUESTED = 'Requested changes on a Change List';
const TYPE_REVIEWED = 'Reviewed a Change List';

const RESULTS_PER_PAGE = 100;
const ONE_DAY_IN_MS = 1000 * 60 * 60 * 24;

// Gerrit prefixes every JSON response with this to prevent XSSI.
const XSSI_PREFIX = ")]}'";

export const gerritInstanceSchema = sourceSchema(
  z
    .strictObject({
      enabled: z.literal(true),
      baseUrl: baseUrlSchema,
      repositoryBaseUrl: urlSchema('repositoryBaseUrl').optional(),
      username: z.string().min(1),
      stopDate: stopDateSchema,
      changesEnabled: z.boolean().default(true),
      commitsEnabled: z.boolean().default(true),
      reviewsEnabled: z.boolean().default(true),
      commentsEnabled: z.boolean().default(true),
      types: z
        .strictObject({
          createdChange: z.string().optional(),
          commit: z.string().optional(),
          commented: z.string().optional(),
          approved: z.string().optional(),
          changesRequested: z.string().optional(),
          reviewed: z.string().optional(),
        })
        .optional(),
      delayMsPerRequest: z.number().nonnegative().default(500),
      tagRules: z.array(tagRuleSchema).optional(),
    })
    .refine(
      (gerrit) =>
        gerrit.changesEnabled ||
        gerrit.commitsEnabled ||
        gerrit.reviewsEnabled ||
        gerrit.commentsEnabled,
      {
        message:
          'At least one of changesEnabled, commitsEnabled, reviewsEnabled or commentsEnabled must be true. Set enabled to false to disable this Gerrit instance.',
      }
    )
);

type GerritInstanceConfig = z.output<typeof gerritInstanceSchema>;
export type EnabledGerritInstanceConfig = Extract<
  GerritInstanceConfig,
  { enabled: true }
>;

function getLinkPrefixes(instance: EnabledGerritInstanceConfig): string[] {
  return [instance.baseUrl, instance.repositoryBaseUrl].filter(
    (url): url is string => Boolean(url)
  );
}

export const gerritSchema = instancesSchema(
  gerritInstanceSchema,
  getLinkPrefixes
);

export type GerritConfig = z.output<typeof gerritSchema>;

type GerritRequest = <T>(url: string) => Promise<T>;

// The config of a Gerrit instance, extended with what is needed during a run.
interface Context extends EnabledGerritInstanceConfig {
  accountId: number;
  request: GerritRequest;
}

interface GerritAccount {
  _account_id: number;
}

interface GerritMessage {
  id: string;
  author?: GerritAccount;
  date: string;
  message: string;
  tag?: string;
}

interface GerritChange {
  project: string;
  subject: string;
  created: string;
  status: string;
  submitted?: string;
  _number: number;
  current_revision?: string;
  messages?: GerritMessage[];
  _more_changes?: boolean;
}

export async function gather(
  { gerrit }: { gerrit?: GerritConfig },
  existingContributions: Contribution[] = []
): Promise<FetchedContribution[]> {
  const instances = (gerrit ?? []).filter(isEnabled);
  if (instances.length === 0) {
    debug('Gerrit source not enabled, skipping');
    return [];
  }

  // Instances are fetched one after the other, each only continuing after its
  // own stored contributions.
  const contributions: FetchedContribution[] = [];
  for (const instance of instances) {
    debug(`Gathering contributions from ${instance.baseUrl}`);
    const storedContributions = existingContributions.filter(
      (contribution) => findInstance(instances, contribution) === instance
    );
    contributions.push(
      ...(await gatherInstance(instance, storedContributions))
    );
  }

  debug('Finished gathering contributions');
  return contributions;
}

// Returns the enabled instance a contribution belongs to, based on its link.
export function findInstance(
  instances: GerritConfig,
  contribution: Pick<Contribution, 'link' | 'source'>
): EnabledGerritInstanceConfig | undefined {
  if (!CATEGORIES.includes(contribution.source)) {
    return undefined;
  }

  return findInstanceByLink(instances, getLinkPrefixes, contribution.link);
}

async function gatherInstance(
  gerrit: EnabledGerritInstanceConfig,
  existingContributions: Contribution[]
): Promise<FetchedContribution[]> {
  const latestCreationDate = (category: string) =>
    getLatestCreationDate(existingContributions, category, gerrit.stopDate);
  const newerThan = (date: Date) => (contribution: FetchedContribution) =>
    contribution.createdAt > date;

  const request = createRequest(gerrit.delayMsPerRequest);
  const context: Context = {
    ...gerrit,
    accountId: await getAccountId(gerrit, request),
    request,
  };

  const latestChange = latestCreationDate(GERRIT_CHANGE_CREATED_CATEGORY);
  const latestCommit = latestCreationDate(GERRIT_COMMIT_CATEGORY);
  const { changes, commits } = await processOwnChanges(
    context,
    getQueryStart(gerrit.stopDate, [
      [gerrit.changesEnabled, latestChange],
      [gerrit.commitsEnabled, latestCommit],
    ])
  );

  const latestReview = latestCreationDate(GERRIT_REVIEW_CATEGORY);
  const latestComment = latestCreationDate(GERRIT_COMMENT_CATEGORY);
  const { reviews, comments } = await processMessages(
    context,
    getQueryStart(gerrit.stopDate, [
      [gerrit.reviewsEnabled, latestReview],
      [gerrit.commentsEnabled, latestComment],
    ])
  );

  return [
    ...changes.filter(newerThan(latestChange)),
    ...commits.filter(newerThan(latestCommit)),
    ...reviews.filter(newerThan(latestReview)),
    ...comments.filter(newerThan(latestComment)),
  ];
}

// Two categories that come from the same query were last fetched together, so
// the query can start at the newest stored contribution of either of them.
// Starting at the older one would fetch everything since the stop date again
// on every run whenever one category has no stored contributions yet (e.g. a
// user who never left a comment without voting). Disabled categories are
// ignored, their date always is the stop date.
function getQueryStart(
  stopDate: string,
  categories: [enabled: boolean, latest: Date][]
): Date {
  return categories
    .filter(([enabled]) => enabled)
    .map(([, latest]) => latest)
    .reduce(
      (newest, latest) => (latest > newest ? latest : newest),
      new Date(stopDate)
    );
}

// Waits `delayMsPerRequest` before every request to the instance except the
// first one.
function createRequest(delayMsPerRequest: number): GerritRequest {
  let isFirstRequest = true;
  return async <T>(url: string): Promise<T> => {
    if (!isFirstRequest && delayMsPerRequest !== 0) {
      await sleep(delayMsPerRequest);
    }
    isFirstRequest = false;
    debug(`Fetching from ${url}`);
    return getGerritData<T>(url);
  };
}

// Change messages only carry the account ID of their author, so the
// configured username (or email) is resolved to its account ID first. An
// unknown account would silently return no contributions, so we abort instead.
async function getAccountId(
  { baseUrl, username }: EnabledGerritInstanceConfig,
  request: GerritRequest
): Promise<number> {
  const account = await request<GerritAccount>(
    `${baseUrl}/accounts/${encodeURIComponent(username)}`
  );
  return account._account_id;
}

// Created changes and commits both come from the user's own changes, so they
// share one query. A change can land any time after it was created. Landing
// updates the change, so searching by update date finds every change merged
// since then as well as every change created since then.
async function processOwnChanges(
  gerrit: Context,
  latest: Date
): Promise<{
  changes: FetchedContribution[];
  commits: FetchedContribution[];
}> {
  if (!gerrit.changesEnabled && !gerrit.commitsEnabled) {
    debug('Fetching changes and commits is disabled, skipping!');
    return { changes: [], commits: [] };
  }

  debug('Getting own changes from Gerrit');
  const ownChanges = await getAllChanges(
    gerrit,
    `owner:${gerrit.accountId} ${afterQualifier(latest)}`,
    gerrit.commitsEnabled ? ['CURRENT_REVISION'] : []
  );

  const changes = gerrit.changesEnabled
    ? ownChanges.map((change) => formatChange(gerrit, change))
    : [];
  const commits = gerrit.commitsEnabled
    ? ownChanges
        .filter((change) => change.status === 'MERGED' && change.submitted)
        .map((change) => formatCommit(gerrit, change))
    : [];

  return { changes, commits };
}

async function processMessages(
  gerrit: Context,
  latest: Date
): Promise<{
  reviews: FetchedContribution[];
  comments: FetchedContribution[];
}> {
  if (!gerrit.reviewsEnabled && !gerrit.commentsEnabled) {
    debug('Fetching reviews and comments is disabled, skipping!');
    return { reviews: [], comments: [] };
  }

  debug('Getting reviewed changes from Gerrit');
  // We can only search for changes and then get the messages from there. A new
  // message updates its change, so searching by update date finds every change
  // with a message newer than that. Own changes are left out, like on GitHub.
  const { accountId } = gerrit;
  const changes = await getAllChanges(
    gerrit,
    `(reviewer:${accountId} OR commentby:${accountId}) -owner:${accountId} ${afterQualifier(latest)}`,
    ['MESSAGES']
  );

  const reviews: FetchedContribution[] = [];
  const comments: FetchedContribution[] = [];
  for (const change of changes) {
    for (const message of change.messages ?? []) {
      if (!isOwnMessage(gerrit, message)) {
        continue;
      }

      const contribution = formatMessage(gerrit, change, message);
      if (contribution.source === GERRIT_REVIEW_CATEGORY) {
        reviews.push(contribution);
      } else {
        comments.push(contribution);
      }
    }
  }

  return {
    reviews: gerrit.reviewsEnabled ? reviews : [],
    comments: gerrit.commentsEnabled ? comments : [],
  };
}

// Messages tagged as autogenerated are created by Gerrit or bots on behalf of
// the user, e.g. when uploading a new patch set or by the commit queue.
function isOwnMessage(gerrit: Context, message: GerritMessage): boolean {
  return (
    message.author !== undefined &&
    message.author._account_id === gerrit.accountId &&
    !message.tag?.startsWith('autogenerated:')
  );
}

// `after:` filters by the update date in the time zone of the server. We go
// back one more day so that no time zone difference can skip anything, the
// results are filtered by their actual date later on.
function afterQualifier(latest: Date): string {
  const date = new Date(latest.getTime() - ONE_DAY_IN_MS);
  return `after:${date.getUTCFullYear()}-${getPadded(
    date.getUTCMonth() + 1
  )}-${getPadded(date.getUTCDate())}`;
}

async function getAllChanges(
  gerrit: Context,
  query: string,
  options: string[] = []
): Promise<GerritChange[]> {
  const allChanges: GerritChange[] = [];
  const pages = changePageGenerator(gerrit, query, options);
  for await (const changes of pages) {
    debug(`Got ${changes.length} changes`);
    allChanges.push(...changes);
  }

  return allChanges;
}

// Gerrit sets _more_changes on the last change of a page as long as there is
// a next page.
async function* changePageGenerator(
  { baseUrl, request }: Context,
  query: string,
  options: string[]
): AsyncGenerator<GerritChange[]> {
  let offset = 0;
  while (true) {
    const params = new URLSearchParams({
      q: query,
      n: `${RESULTS_PER_PAGE}`,
      S: `${offset}`,
    });
    options.forEach((option) => params.append('o', option));
    const changes = await request<GerritChange[]>(
      `${baseUrl}/changes/?${params}`
    );
    yield changes;

    if (!changes.at(-1)?._more_changes) {
      debug('We are done!');
      return;
    }
    offset += changes.length;
  }
}

async function getGerritData<T>(url: string): Promise<T> {
  const response = await requestOk(url, 'Gerrit');
  const text = await response.text();
  return JSON.parse(
    text.startsWith(XSSI_PREFIX) ? text.slice(XSSI_PREFIX.length) : text
  ) as T;
}

// Gerrit timestamps are in UTC with nanoseconds, e.g.
// "2026-11-10 23:38:10.000000000".
function parseDate(timestamp: string): Date {
  return new Date(`${timestamp.slice(0, 23).replace(' ', 'T')}Z`);
}

function getChangeUrl(baseUrl: string, change: GerritChange): string {
  return `${baseUrl}/c/${change.project}/+/${change._number}`;
}

function formatChange(
  { baseUrl, types }: Context,
  change: GerritChange
): FetchedContribution {
  return {
    createdAt: parseDate(change.created),
    description: change.subject,
    link: getChangeUrl(baseUrl, change),
    type: types?.createdChange || TYPE_CREATED_CHANGE,
    source: GERRIT_CHANGE_CREATED_CATEGORY,
  };
}

// Links to the landed commit in the repository browser (Gitiles) if
// `repositoryBaseUrl` is configured, otherwise to the change.
function formatCommit(
  { baseUrl, repositoryBaseUrl, types }: Context,
  change: GerritChange
): FetchedContribution {
  const revision = change.current_revision;

  return {
    createdAt: parseDate(change.submitted!),
    description: `${change.project}: ${change.subject}`,
    link:
      repositoryBaseUrl && revision
        ? `${repositoryBaseUrl}/${change.project}/+/${revision}`
        : getChangeUrl(baseUrl, change),
    type: types?.commit || TYPE_COMMIT,
    source: GERRIT_COMMIT_CATEGORY,
  };
}

// The first line of a message holds the votes of the reply, e.g.
// "Patch Set 1: Code-Review+1 Commit-Queue+2". A reply with at least one vote
// is a review, one without is a comment. Only label votes count, other text on
// that line (e.g. "-Code-Review" when removing a vote, or "Ready for review")
// does not.
const FIRST_LINE_REGEX = /^Patch Set \d+:(.*)/;
const VOTE_REGEX = /(?:^|\s)[A-Za-z][\w-]*[+-]\d+(?=\s|$)/;

function formatMessage(
  { baseUrl, types }: Context,
  change: GerritChange,
  message: GerritMessage
): FetchedContribution {
  const firstLine = FIRST_LINE_REGEX.exec(message.message)?.[1] ?? '';
  const codeReview = /(?:^|\s)Code-Review([+-]\d+)/.exec(firstLine)?.[1];
  const isReview = VOTE_REGEX.test(firstLine);

  const type = (() => {
    if (!isReview) {
      return types?.commented || TYPE_COMMENTED;
    }

    if (codeReview?.startsWith('+')) {
      return types?.approved || TYPE_APPROVED;
    }

    if (codeReview?.startsWith('-')) {
      return types?.changesRequested || TYPE_CHANGES_REQUESTED;
    }

    return types?.reviewed || TYPE_REVIEWED;
  })();

  return {
    createdAt: parseDate(message.date),
    description: change.subject,
    link: `${getChangeUrl(baseUrl, change)}#message-${message.id}`,
    type,
    source: isReview ? GERRIT_REVIEW_CATEGORY : GERRIT_COMMENT_CATEGORY,
  };
}
