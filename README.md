# volunteer-contributions-fetch

This library fetches contributions from several different sources and saves them in a JSON file. This can be used to track your own volunteer contributions. An example of this can be found on [Michael's website](https://mkohler.dev/contributions/).

## Sources

### Supported Sources

Currently the following sources are supported. Feel free to contribute a PR if you'd like to support another source!

- GitHub
  - Commits
  - Issues created
  - Comments on issues
  - PRs
  - PR Reviews
- Gerrit
  - Changes created
  - Commits (changes that landed)
  - Reviews
  - Comments on changes
- Bugzilla
  - Bug reported
  - Bug commented on
- MediaWiki
  - Page edited
- Discourse
  - Topic created
  - Post created
- Mozilla Community Portal
  - Participated in event
  - Participated in campaign
- OpenStreetMap
  - Changesets
- Phabricator
  - Revision created
  - Revision updated

Each of the sources can be enabled separately. See the configuration section below.

### Possible future sources

The following sources would be interesting for (at least) Mozilla contributors, however they do not expose an activity API endpoint to easily gather information for a certain user.

- support.mozilla.org
- Pontoon

## Usage

First install the package from npm:

```bash
npm install volunteer-contributions-fetch
```

Then you can create a file in your project which runs the fetch operation and provides the necessary config:

```js
import { fetchAll } from 'volunteer-contributions-fetch';

const config = {}; // See below for documentation and a sample config

fetchAll(config);
```

### Usage without output file

This can also be used without having to rely on an `outputFile`. For this case the `fetchAll` function returns all contributions. Additionally you can also pass existing contributions to the function and these will be considered as well. The return value and the parameter of the function work the same as having an `outputFile`.

```js
import { fetchAll } from 'volunteer-contributions-fetch';

const config = {}; // See below for documentation and a sample config
const existingContributions = [{ ... }];

const results = await fetchAll(config, existingContributions);
// results is now all existing contributions plus any newly fetched contribution
```

Note that passing existing contributions this way will be ignored if a `outputFile` is used. Instead the existing contributions will be read from the `outputFile` if it already exists.

### Backfilling GitHub

Regular runs only fetch GitHub contributions newer than the ones already saved. If you add a new pattern to the GitHub `filter` (or move the `stopDate` further back), older matching contributions are therefore not fetched. To get them, run a one-off backfill with `backfillGitHub` after updating your config:

```js
import { backfillGitHub } from 'volunteer-contributions-fetch';

const config = {}; // Same config as for fetchAll, including the new filter pattern

await backfillGitHub(config, {
  orgs: ['common-voice'],
  startDate: '2016-01-01',
});
```

The search is limited to the given organizations, users or repositories, so only the contributions needed are fetched instead of your full history. Only the GitHub source is fetched, the result is merged into the saved contributions the same way `fetchAll` does (including the `outputFile` and the optional existing contributions parameter). Contributions found by the backfill still need to match `filter`, and contributions that are already saved are skipped. Contributions newer than the newest saved contribution of the same type (or the `stopDate` if there is none) are skipped as well, as regular runs continue after that one and would otherwise miss contributions outside of the backfilled organizations, users or repositories. The next regular run fetches them instead. Remove the call again once it has run, regular runs keep the backfilled contributions.

| Option      | Data Type | Required | Default           | Description                                                         |
| ----------- | --------- | -------- | ----------------- | ------------------------------------------------------------------- |
| `orgs`      | string[]  | No\*     | -                 | Organizations to search in, e.g. `['common-voice']`.                |
| `users`     | string[]  | No\*     | -                 | Users whose repositories to search in.                              |
| `repos`     | string[]  | No\*     | -                 | Repositories to search in, in the form `owner/repo`.                |
| `startDate` | string    | No       | GitHub `stopDate` | `new Date()` parseable string, earliest date to backfill.           |
| `endDate`   | string    | No       | today             | `new Date()` parseable string, latest date to backfill (inclusive). |

\* At least one of `orgs`, `users` or `repos` is required. Each of them is searched separately.

## Configuration

You can configure the different providers with a config you pass into the `fetchAll` function call. These config parameters are outlined below. The config gets validated and you might get an error if you haven't specified all necessary properties or if the config contains unknown top-level keys (for example a misspelled source name).

Additionally to the configuration file, we also require some environment variables to be set:

- `GITHUB_TOKEN` with a GitHub token, if the GitHub source is enabled
- `PHABRICATOR_TOKEN` with a Phabricator Conduit API token, if the Phabricator source is enabled (or the variable configured via `tokenEnvVar`)

While these tokens could potentially also be included the config, we want to make it hard to mistakenly publish secrets within code.

### Configuration documentation

This section documents all the possible configuration values. For examples see the sample configuration below.

#### General

| Field             | Data Type | Required | Default | Description                                                                                                        |
| ----------------- | --------- | -------- | ------- | ------------------------------------------------------------------------------------------------------------------ |
| `outputFile`      | string    | No       | -       | Path to contributions output file. Contributions are read from this file and new contributions will be added here. |
| `bugzilla`        | Object    | No       | -       | Bugzilla configuration options (see below)                                                                         |
| `communityPortal` | Object    | No       | -       | Community Portal configuration options (see below)                                                                 |
| `discourse`       | Object    | No       | -       | Discourse configuration options (see below)                                                                        |
| `github`          | Object    | No       | -       | GitHub configuration options (see below)                                                                           |
| `mediaWiki`       | Object    | No       | -       | MediaWiki configuration options (see below)                                                                        |
| `osm`             | Object    | No       | -       | OpenStreetMap configuration options (see below)                                                                    |
| `phabricator`     | Array     | No       | -       | List of Phabricator instance configurations (see below)                                                            |

The fields marked as required below are only required if the source is enabled. To disable a source, `{ enabled: false }` is enough and any other fields are ignored.

#### Bugzilla

| Field                 | Data Type | Required | Default                   | Description                                                                                                         |
| --------------------- | --------- | -------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `enabled`             | boolean   | Yes      | -                         | Indicates whether this data source is enabled. Alternatively you can also leave off the `bugzilla` object entirely. |
| `baseUrl`             | string    | Yes      | -                         | API base url without trailing slash (for example: `https://bugzilla.mozilla.org`)                                   |
| `username`            | string    | Yes      | -                         | Username on Bugzilla                                                                                                |
| `stopDate`            | string    | Yes      | -                         | `new Date()` parseable string containing a date of possibly earliest contribution to track                          |
| `types`               | Object    | No       | -                         | Object containing the different labels below                                                                        |
| `types.createdType`   | string    | No       | Created a Bug Report      | Label for entries related to having report a bug/enhancement.                                                       |
| `types.commentedType` | string    | No       | Commented on a Bug Report | Label for entries related to having commented on a bug/enhancement.                                                 |
| `delayMsPerRequest`   | number    | No       | 500                       | Delay between each request to Bugzilla. You might hit rate limiting if you set this lower than default.             |
| `tagRules`            | Array     | No       | -                         | Rules to tag contributions, see [Tagging](#tagging).                                                                |

#### Community Portal

| Field               | Data Type | Required | Default                    | Description                                                                                                                |
| ------------------- | --------- | -------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | boolean   | Yes      | -                          | Indicates whether this data source is enabled. Alternatively you can also leave off the `communityPortal` object entirely. |
| `baseUrl`           | string    | Yes      | -                          | Community Portal base url without trailing slash                                                                           |
| `username`          | string    | Yes      | -                          | Username on the Community Portal                                                                                           |
| `participationType` | string    | No       | Participated in an event   | Label for entries related to having participated in an event.                                                              |
| `campaignType`      | string    | No       | Participated in a campaign | Label for entries related to having participated in a campaign                                                             |
| `tagRules`          | Array     | No       | -                          | Rules to tag contributions, see [Tagging](#tagging).                                                                       |

#### Discourse

| Field               | Data Type | Required | Default                   | Description                                                                                                                     |
| ------------------- | --------- | -------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | boolean   | Yes      | -                         | Indicates whether this data source is enabled. Alternatively you can also leave off the `discourse` object entirely.            |
| `baseUrl`           | string    | Yes      | -                         | API base url without trailing slash                                                                                             |
| `username`          | string    | Yes      | -                         | Username on Discourse                                                                                                           |
| `topicType`         | string    | No       | Created Discourse Topic   | Label for entries related to having created a new topic.                                                                        |
| `postType`          | string    | No       | Posted on Discourse Topic | Label for entries related to having posted on an existing topic.                                                                |
| `keepDeletedPost`   | boolean   | No       | false                     | If a post gets deleted and can't be queried anymore, setting this to `true` will not delete it from the previous contributions. |
| `delayMsPerRequest` | number    | No       | 500                       | Delay between each request to Discourse. You might hit rate limiting if you set this lower than default.                        |
| `tagRules`          | Array     | No       | -                         | Rules to tag contributions, see [Tagging](#tagging).                                                                            |

#### GitHub

| Field                       | Data Type | Required | Default                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------- | --------- | -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `enabled`                   | boolean   | Yes      | -                                   | Indicates whether this data source is enabled. Alternatively you can also leave off the `github` object entirely.                                                                                                                                                                                                                                                                                                                                                                                      |
| `allowPrivate`              | boolean   | No       | false                               | Will throw if you pass a `GITHUB_TOKEN` with possible private repo scope. In most cases you will not want to have a token with private scope. Please think twice before enabling this config. When using fine-grained tokens, you need to set this to `true` manually as we can't detect the scopes. In that case, we can't guarantee anything! When enabled, the visibility of each repository is looked up once per run and contributions in private repositories are stored without title and link. |
| `commentsEnabled`           | boolean   | No       | true                                | Indicates whether fetching comments is enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `commitsEnabled`            | boolean   | No       | true                                | Indicates whether fetching commits is enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `issuesEnabled`             | boolean   | No       | true                                | Indicates whether fetching issues and PRs is enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `reviewsEnabled`            | boolean   | No       | true                                | Indicates whether fetching reviews is enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `username`                  | string    | Yes      | -                                   | Username on GitHub                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `stopDate`                  | string    | Yes      | -                                   | `new Date()` parseable string containing a date of possibly earliest contribution to track                                                                                                                                                                                                                                                                                                                                                                                                             |
| `filter`                    | string    | Yes      | -                                   | Regex to apply to each entry to filter for organization/repo names. For example: `mozilla` to only include orgs and repos that contain "mozilla".                                                                                                                                                                                                                                                                                                                                                      |
| `types`                     | Object    | No       | -                                   | Object containing the different labels below                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `types.commit`              | string    | No       | GitHub Commit                       | Label for entries related to GitHub commits                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `types.privateCommit`       | string    | No       | Commit in private repository        | Label for entries related to private GitHub commits                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `types.privateContribution` | string    | No       | Contribution in private repository  | Description for issues, PRs, comments and reviews in private repositories (only used with `allowPrivate`)                                                                                                                                                                                                                                                                                                                                                                                              |
| `types.createdPR`           | string    | No       | Created PR                          | Label for entries related to opening GitHub PRs                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `types.createdIssue`        | string    | No       | Created Issue Report                | Label for entries related to creating GitHub issues                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `types.commented`           | string    | No       | Commented on an Issue               | Label for entries related to commenting on an issue                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `types.commentedPR`         | string    | No       | Commented on a Pull Request         | Label for entries related to commenting on a GitHub PR (comment or review)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `types.approvedPR`          | string    | No       | Approved a Pull Request             | Label for entries related to approving a GitHub PR                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `types.changesRequestedPR`  | string    | No       | Requested changes on a Pull Request | Label for entries related to requesting changes on a GitHub PR                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `types.reviewedPR`          | string    | No       | Reviewed a Pull Request             | Label for entries related to reviewing a GitHub PR (fallback)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `delayMsPerRequest`         | number    | No       | 2000                                | Delay between each request to GitHub. You might hit rate limiting if you set this lower than default.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tagRules`                  | Array     | No       | -                                   | Rules to tag contributions, see [Tagging](#tagging). Each rule additionally requires a `pattern`: a regex matched against the link of the contribution. Rules only apply to contributions already accepted by `filter`, and never to contributions in private repositories.                                                                                                                                                                                                                            |

#### Gerrit

`gerrit` is an array, so you can fetch from multiple Gerrit instances. Each entry configures one instance with its own account, types and tag rules, and the instances are fetched one after the other. Saved contributions are assigned to their instance by their link, so every enabled instance needs its own `baseUrl` and `repositoryBaseUrl`.

| Field                    | Data Type | Required | Default                            | Description                                                                                                                                                                                              |
| ------------------------ | --------- | -------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                | boolean   | Yes      | -                                  | Indicates whether this instance is enabled. Alternatively you can also leave off the instance or the `gerrit` array entirely.                                                                            |
| `baseUrl`                | string    | Yes      | -                                  | Gerrit base url without trailing slash (for example: `https://chromium-review.googlesource.com`)                                                                                                         |
| `repositoryBaseUrl`      | string    | No       | -                                  | Gitiles base url without trailing slash (for example: `https://chromium.googlesource.com`). Commits link to `<repositoryBaseUrl>/<project>/+/<sha>`. Without it, commits link to their change on Gerrit. |
| `username`               | string    | Yes      | -                                  | Username or email of your Gerrit account. It needs to be an existing account, otherwise the run fails.                                                                                                   |
| `stopDate`               | string    | Yes      | -                                  | `new Date()` parseable string containing a date of possibly earliest contribution to track                                                                                                               |
| `changesEnabled`         | boolean   | No       | true                               | Indicates whether fetching created changes is enabled.                                                                                                                                                   |
| `commitsEnabled`         | boolean   | No       | true                               | Indicates whether fetching commits (changes that landed) is enabled.                                                                                                                                     |
| `reviewsEnabled`         | boolean   | No       | true                               | Indicates whether fetching reviews (replies with votes on changes of others) is enabled.                                                                                                                 |
| `commentsEnabled`        | boolean   | No       | true                               | Indicates whether fetching comments (replies without votes on changes of others) is enabled.                                                                                                             |
| `types`                  | Object    | No       | -                                  | Object containing the different labels below                                                                                                                                                             |
| `types.createdChange`    | string    | No       | Created a Change List              | Label for entries related to uploading a new change                                                                                                                                                      |
| `types.commit`           | string    | No       | Commit                             | Label for entries related to a change that landed                                                                                                                                                        |
| `types.commented`        | string    | No       | Commented on a Change List         | Label for entries related to replying on a change without a vote                                                                                                                                         |
| `types.approved`         | string    | No       | Approved a Change List             | Label for entries related to a positive `Code-Review` vote                                                                                                                                               |
| `types.changesRequested` | string    | No       | Requested changes on a Change List | Label for entries related to a negative `Code-Review` vote                                                                                                                                               |
| `types.reviewed`         | string    | No       | Reviewed a Change List             | Label for entries related to a reply with other votes (fallback)                                                                                                                                         |
| `delayMsPerRequest`      | number    | No       | 500                                | Delay between each request to Gerrit. You might hit rate limiting if you set this lower than default.                                                                                                    |
| `tagRules`               | Array     | No       | -                                  | Rules to tag contributions of this instance, see [Tagging](#tagging).                                                                                                                                    |

Created changes and commits are fetched with one search, and so are reviews and comments. Each search continues after the newest saved contribution of its enabled categories. If you enable a category later on (for example `commentsEnabled` after running without it), its contributions older than that are not fetched. To fetch them, remove the saved contributions of the other category of that search (for comments: reviews) from the existing contributions, so that the search starts at `stopDate` again.

#### MediaWiki

| Field               | Data Type | Required | Default   | Description                                                                                                                                                       |
| ------------------- | --------- | -------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | boolean   | Yes      | -         | Indicates whether this data source is enabled. Alternatively you can also leave off the `mediaWiki` object entirely.                                              |
| `baseUrl`           | string    | Yes      | -         | URL of the wiki's `api.php`, e.g. `https://wiki.mozilla.org/api.php`. Any query string is ignored, so the previous `?action=feedcontributions` URLs keep working. |
| `username`          | string    | Yes      | -         | Username on MediaWiki                                                                                                                                             |
| `editType`          | string    | No       | Wiki Edit | Label for entries related to having edited an article.                                                                                                            |
| `stopDate`          | string    | Yes      | -         | `new Date()` parseable string containing a date of possibly earliest contribution to track                                                                        |
| `delayMsPerRequest` | number    | No       | 2000      | Delay between each request to MediaWiki. You might hit rate limiting if you set this lower than default.                                                          |
| `tagRules`          | Array     | No       | -         | Rules to tag contributions, see [Tagging](#tagging).                                                                                                              |

#### OpenStreetMaps

| Field               | Data Type | Required | Default | Description                                                                                                    |
| ------------------- | --------- | -------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `enabled`           | boolean   | Yes      | -       | Indicates whether this data source is enabled. Alternatively you can also leave off the `osm` object entirely. |
| `displayName`       | string    | Yes      | -       | Username on OpenStreetMaps                                                                                     |
| `stopDate`          | string    | Yes      | -       | `new Date()` parseable string containing a date of possibly earliest contribution to track                     |
| `delayMsPerRequest` | number    | No       | 1000    | Delay between each request to OpenStreetMap. You might hit rate limiting if you set this lower than default.   |
| `tagRules`          | Array     | No       | -       | Rules to tag contributions, see [Tagging](#tagging).                                                           |

#### Phabricator

An array of instance configurations, so multiple Phabricator servers can be fetched at once. By default, each instance reads its Conduit API token from the `PHABRICATOR_TOKEN` environment variable (override with `tokenEnvVar`).

| Field                     | Data Type | Required | Default             | Description                                                                                            |
| ------------------------- | --------- | -------- | ------------------- | ------------------------------------------------------------------------------------------------------ |
| `enabled`                 | boolean   | Yes      | -                   | Indicates whether this instance is enabled.                                                            |
| `baseUrl`                 | string    | Yes      | -                   | Phabricator base URL without trailing slash (for example: `https://phabricator.services.mozilla.com`). |
| `username`                | string    | Yes      | -                   | Username on Phabricator.                                                                               |
| `tokenEnvVar`             | string    | No       | `PHABRICATOR_TOKEN` | Name of the environment variable holding the Conduit API token for this instance.                      |
| `stopDate`                | string    | Yes      | -                   | `new Date()` parseable string containing a date of possibly earliest contribution to track.            |
| `revisionsCreatedEnabled` | boolean   | No       | `true`              | Whether to track created Differential revisions.                                                       |
| `revisionsUpdatedEnabled` | boolean   | No       | `true`              | Whether to track author `update` transactions on Differential revisions (via `transaction.search`).    |
| `types`                   | Object    | No       | -                   | Object containing custom labels for the entries below.                                                 |
| `types.createdRevision`   | string    | No       | Created a Revision  | Label for entries related to creating a Differential revision.                                         |
| `types.updatedRevision`   | string    | No       | Updated a Revision  | Label for entries related to updating a Differential revision.                                         |
| `delayMsPerRequest`       | number    | No       | 500                 | Delay between Conduit API requests.                                                                    |
| `tagRules`                | Array     | No       | -                   | Rules to tag contributions, see [Tagging](#tagging).                                                   |

#### Tagging

Every source accepts a `tagRules` array to add tags to its contributions, for example to distinguish volunteer work from work done for an employer. Each contribution is matched against the rules in order and gets the tags of the first matching rule. Tags never change which contributions are fetched, a contribution matching no rule is saved without tags.

| Field                 | Data Type | Required    | Default | Description                                                                                                                                          |
| --------------------- | --------- | ----------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tags`                | string[]  | Yes         | -       | Tags to add to matching contributions.                                                                                                               |
| `pattern`             | string    | GitHub only | -       | Regex matched against the link of the contribution. Only available and required for the GitHub source.                                               |
| `dateRange`           | Object    | No          | -       | Only match contributions created within this range. Without a range, the rule matches contributions of any date.                                     |
| `dateRange.startDate` | string    | No          | -       | `new Date()` parseable string, contributions created at or after this date match. Leave it off to have no lower bound.                               |
| `dateRange.endDate`   | string    | No          | -       | `new Date()` parseable string, contributions created at or before this date match. Leave it off to have no upper bound, e.g. for a current employer. |

Matching contributions get a `tags` array in the output, others have no `tags` property. Rules are applied to saved contributions of enabled sources on every run as well, so changing rules updates existing contributions without fetching them again.

```js
github: {
  // ...
  filter: 'mozilla|common-voice',
  tagRules: [
    {
      pattern: 'github.com/mozilla/',
      tags: ['employed'],
      dateRange: { startDate: '2020-03-01', endDate: '2024-06-30' },
    },
    { pattern: 'common-voice', tags: ['volunteer'] },
  ],
},
discourse: {
  // ...
  tagRules: [
    { tags: ['employed'], dateRange: { startDate: '2020-03-01' } },
    { tags: ['volunteer'] },
  ],
},
```

### Sample configuration

```js
const config = {
  outputFile: `${import.meta.dirname}/_data/contributions.json`,
  bugzilla: {
    enabled: true,
    baseUrl: 'https://bugzilla.mozilla.org',
    username: 'email@email.example',
    stopDate: '2008-01-01',
  },
  communityPortal: {
    enabled: true,
    baseUrl: 'https://community.mozilla.org/people',
    username: 'mkohler',
    participationType: 'Participated in an event',
    campaignType: 'Participated in a campaign',
  },
  discourse: {
    enabled: true,
    baseUrl: 'https://discourse.mozilla.org',
    username: 'mkohler',
    topicType: 'Created Discourse Topic',
    postType: 'Posted on Discourse Topic',
    keepDeletedPost: true,
  },
  mediaWiki: {
    enabled: true,
    baseUrl: 'https://wiki.mozilla.org/api.php',
    username: 'michaelkohler',
    editType: 'Wiki Edit',
    stopDate: '2012-05-01',
  },
  github: {
    enabled: true,
    username: 'MichaelKohler',
    stopDate: '2008-01-01',
    filter: 'mozilla|common-voice|reps',
    types: {
      commit: 'GitHub Commit',
      privateCommit: 'Commit in private repository',
      privateContribution: 'Contribution in private repository',
      createdPR: 'Created PR',
      createdIssue: 'Created Issue Report',
      commented: 'Commented on an Issue',
      commentedPR: 'Commented on a Pull Request',
      approvedPR: 'Approved a Pull Request',
      changesRequestedPR: 'Requested changes on a Pull Request',
      reviewedPR: 'Reviewed a Pull Request',
    },
  },
  gerrit: [
    {
      enabled: true,
      baseUrl: 'https://chromium-review.googlesource.com',
      repositoryBaseUrl: 'https://chromium.googlesource.com',
      username: 'email@email.example',
      stopDate: '2020-01-01',
    },
  ],
  osm: {
    enabled: true,
    displayName: 'foo',
    stopDate: '2010-01-01',
  },
  phabricator: [
    {
      enabled: true,
      baseUrl: 'https://phabricator.services.mozilla.com',
      username: 'mkohler',
      stopDate: '2020-01-01',
    },
  ],
};
```

## Developing

Any issues or PRs are welcome! Before doing major changes, please create an issue elaborating on the approach.

### Setup

```bash
npm ci
```

### Tests

```bash
npm test
```

### Testing changes

First copy the example env file and adjust it to reflect your tokens.

```bash
cp .env.example .env
```

You then can use `npm run example` which uses `fetchAll` if you would like to test changes within this project. The configuration for this can be adjusted in `example/index.js`. A full sample config can be found in the configuration section above. Please make sure to not include testing config file changes when committing! The file is not ignored to make it so that new checkouts do not have to copy around a file first.

### Linting

```bash
npm run eslint
```

### Deployments

Please use [Angular Commit Message Conventions](https://github.com/angular/angular/blob/master/CONTRIBUTING.md#-commit-message-format) when contributing to this project, as depending on the commit message the GitHub Action will directly publish a new version of the package.
