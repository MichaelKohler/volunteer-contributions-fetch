import fs from 'fs/promises';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import * as communityPortal from './community-portal.js';
import * as discourse from './discourse.js';
import * as gerrit from './gerrit.js';
import * as github from './github.js';
import * as osm from './osm.js';
import * as phabricator from './phabricator.js';
import * as wiki from './wiki.js';

import * as validator from './validator.js';
import {
  backfillGitHub as backfillGitHubTyped,
  fetchAll as fetchAllTyped,
} from './fetch.js';
import type { BackfillOptions } from './github.js';
import { loose } from './test-helpers.js';
import type { Contribution } from './types.js';

// validateConfig is mocked and the sources are stubbed, so configs and
// contributions only carry what a test needs.
function fetchAll(config: unknown, contributions?: unknown) {
  return fetchAllTyped(
    config as validator.ConfigInput,
    contributions as Contribution[] | undefined
  );
}

function backfillGitHub(
  config: unknown,
  options: unknown,
  contributions?: unknown
) {
  return backfillGitHubTyped(
    config as validator.ConfigInput,
    options as BackfillOptions,
    contributions as Contribution[] | undefined
  );
}

const config = {
  outputFile: '/tmp/file',
};

const wikiEnabledConfig = {
  ...config,
  mediaWiki: { enabled: true },
};

const tempFile = expect.stringMatching(
  new RegExp(`^${config.outputFile}\\.${process.pid}\\.[0-9a-f-]{36}\\.tmp$`)
);

const originalJSONParse = JSON.parse;

beforeEach(() => {
  vi.spyOn(fs, 'readFile');
  vi.spyOn(fs, 'writeFile');
  vi.spyOn(fs, 'rename');
  vi.spyOn(fs, 'rm');
  vi.spyOn(JSON, 'parse');
  loose(vi.spyOn(validator, 'validateConfig')).mockImplementation(
    (config) => config
  );
  loose(vi.spyOn(communityPortal, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(discourse, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(gerrit, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(github, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(github, 'backfill')).mockReturnValue([]);
  loose(vi.spyOn(osm, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(phabricator, 'gather')).mockReturnValue([]);
  loose(vi.spyOn(wiki, 'gather')).mockReturnValue([]);
});

afterEach(() => {
  vi.resetAllMocks();
});

test('should create a contributions file if file does not exist', async () => {
  const error: NodeJS.ErrnoException = new Error('oh no, no config file!');
  error.code = 'ENOENT';
  loose(fs.readFile).mockImplementationOnce(() => {
    throw error;
  });
  await fetchAll(config);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(fs.writeFile).toHaveBeenCalledWith(tempFile, '[]');
  expect(fs.rename).toHaveBeenCalledWith(tempFile, config.outputFile);
});

test('should ignore passed contributions if output file does not exist', async () => {
  const error: NodeJS.ErrnoException = new Error('oh no, no config file!');
  error.code = 'ENOENT';
  loose(fs.readFile).mockImplementationOnce(() => {
    throw error;
  });
  const passedContributions = [{ source: 'existing' }];

  const result = await fetchAll(config, passedContributions);
  expect(result).toStrictEqual([]);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(fs.writeFile).toHaveBeenCalledWith(tempFile, '[]');
});

test('should write output file through a temporary file', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);

  await fetchAll(config);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(loose(fs.writeFile).mock.calls[0]?.[0]).toEqual(tempFile);
  expect(fs.rename).toHaveBeenCalledOnce();
  expect(fs.rename).toHaveBeenCalledWith(tempFile, config.outputFile);
});

test('should not replace output file and remove temporary file if writing fails', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);
  loose(fs.writeFile).mockRejectedValueOnce(new Error('disk full'));

  await expect(fetchAll(config)).rejects.toThrow('disk full');
  expect(fs.rename).not.toHaveBeenCalled();
  expect(fs.rm).toHaveBeenCalledWith(tempFile, { force: true });
});

test('should use a unique temporary file for each write', async () => {
  loose(JSON.parse).mockReturnValue([]);
  loose(github.gather).mockResolvedValue([{ source: 'github' }]);

  await Promise.all([fetchAll(config), fetchAll(config)]);
  expect(fs.writeFile).toHaveBeenCalledTimes(2);
  const [first, second] = loose(fs.writeFile).mock.calls.map(([file]) => file);
  expect(first).not.toBe(second);
  expect(fs.rename).toHaveBeenCalledWith(first, config.outputFile);
  expect(fs.rename).toHaveBeenCalledWith(second, config.outputFile);
});

test('should throw and not overwrite file if output file is corrupt', async () => {
  loose(fs.readFile).mockResolvedValueOnce('{ not json');
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);

  await expect(fetchAll(config)).rejects.toThrow(
    'Could not read existing output file'
  );
  expect(github.gather).not.toHaveBeenCalled();
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should throw and not overwrite file if output file is not an array', async () => {
  loose(fs.readFile).mockResolvedValueOnce('{}');
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);

  await expect(fetchAll(config)).rejects.toThrow(
    'Could not read existing output file'
  );
  expect(github.gather).not.toHaveBeenCalled();
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should throw and not overwrite file if output file is not readable', async () => {
  const error: NodeJS.ErrnoException = new Error('permission denied');
  error.code = 'EACCES';
  loose(fs.readFile).mockRejectedValueOnce(error);

  await expect(fetchAll(config)).rejects.toThrow('permission denied');
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should not write file if there was nothing to do', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  await fetchAll(config);
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should consider saved contributions if not full-fetch source', async () => {
  const existingContributions = [{ source: 'keep_me' }];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);

  await fetchAll(config);
  expect(fs.writeFile).toHaveBeenCalledOnce();

  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string).length
  ).toBe(2);
});

test('should ignore saved contributions if full-fetch source', async () => {
  const existingContributions = [
    { source: 'wiki', link: 'https://example.com/1' },
    { source: 'wiki', link: 'https://example.com/2' },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(github.gather).mockResolvedValueOnce([
    { source: 'github', link: 'https://example.com/3' },
  ]);
  loose(wiki.gather).mockResolvedValueOnce([
    { source: 'wiki', link: 'https://example.com/4' },
  ]);

  await fetchAll(wikiEnabledConfig);
  expect(fs.writeFile).toHaveBeenCalledOnce();

  const written = originalJSONParse(
    loose(fs.writeFile).mock.calls[0]?.[1] as string
  );
  expect(written.map(({ link }: Contribution) => link).sort()).toEqual([
    'https://example.com/3',
    'https://example.com/4',
  ]);
});

test('should keep saved contributions if full-fetch source returns nothing', async () => {
  const existingContributions = [
    { source: 'wiki', link: 'https://example.com/1' },
    { source: 'wiki', link: 'https://example.com/2' },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(github.gather).mockResolvedValueOnce([
    { source: 'github', link: 'https://example.com/3' },
  ]);

  await fetchAll(wikiEnabledConfig);
  expect(fs.writeFile).toHaveBeenCalledOnce();

  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string).length
  ).toBe(3);
});

test('should keep saved contributions only of full-fetch categories returning nothing', async () => {
  const existingContributions = [
    { source: 'community-portal-events', link: 'https://example.com/1' },
    { source: 'community-portal-campaigns', link: 'https://example.com/2' },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(communityPortal.gather).mockResolvedValueOnce([
    { source: 'community-portal-events', link: 'https://example.com/3' },
  ]);

  await fetchAll({ ...config, communityPortal: { enabled: true } });
  expect(fs.writeFile).toHaveBeenCalledOnce();

  const written = originalJSONParse(
    loose(fs.writeFile).mock.calls[0]?.[1] as string
  );
  expect(written.map(({ link }: Contribution) => link).sort()).toEqual([
    'https://example.com/2',
    'https://example.com/3',
  ]);
});

test('should keep saved contributions of disabled full-fetch source', async () => {
  const existingContributions = [
    { source: 'wiki', link: 'https://example.com/1' },
    { source: 'discourse-posts', link: 'https://example.com/2' },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(github.gather).mockResolvedValueOnce([
    { source: 'github', link: 'https://example.com/3' },
  ]);

  await fetchAll({ ...config, discourse: { enabled: false } });
  expect(fs.writeFile).toHaveBeenCalledOnce();

  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string).length
  ).toBe(3);
});

test('should take all return values', async () => {
  const existingContributions: Contribution[] = [];
  loose(JSON.parse).mockReturnValue(existingContributions);

  loose(communityPortal.gather).mockResolvedValueOnce([
    { source: 'community-portal' },
  ]);
  loose(discourse.gather).mockResolvedValueOnce([{ source: 'discourse' }]);
  loose(github.gather).mockResolvedValueOnce([{ source: 'github' }]);
  loose(osm.gather).mockResolvedValueOnce([{ source: 'osm' }]);
  loose(wiki.gather).mockResolvedValueOnce([{ source: 'wiki' }]);

  await fetchAll(config);
  expect(fs.writeFile).toHaveBeenCalledOnce();

  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string).length
  ).toBe(5);
});

test('should return contributions', async () => {
  const existingContributions: Contribution[] = [];
  loose(JSON.parse).mockReturnValue(existingContributions);

  const contributions = [{ source: 'community-portal' }];
  loose(communityPortal.gather).mockResolvedValueOnce(contributions);

  const result = await fetchAll(config);
  expect(result).toStrictEqual(contributions);
});

test('should consider passed contributions', async () => {
  const contributions = [{ source: 'community-portal' }];
  loose(communityPortal.gather).mockResolvedValueOnce(contributions);
  const existingContributions = [
    { source: 'existing', link: 'https://example.com/1' },
    { source: 'existing', link: 'https://example.com/2' },
  ];

  const result = await fetchAll({}, existingContributions);
  expect(result).toStrictEqual([...existingContributions, ...contributions]);
});

test('should write file if one entry was added and another removed', async () => {
  const existingContributions = [
    {
      source: 'wiki',
      link: 'https://example.com/removed',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  const added = {
    source: 'wiki',
    link: 'https://example.com/added',
    createdAt: new Date('2024-01-02T00:00:00.000Z'),
  };
  loose(wiki.gather).mockResolvedValueOnce([added]);

  await fetchAll(wikiEnabledConfig);
  expect(fs.writeFile).toHaveBeenCalledOnce();

  const written = originalJSONParse(
    loose(fs.writeFile).mock.calls[0]?.[1] as string
  );
  expect(written).toStrictEqual([
    {
      source: 'wiki',
      link: 'https://example.com/added',
      createdAt: '2024-01-02T00:00:00.000Z',
    },
  ]);
});

test('should not write file if fetched entries match saved ones', async () => {
  const existingContributions = [
    {
      source: 'wiki',
      link: 'https://example.com/1',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(wiki.gather).mockResolvedValueOnce([
    {
      source: 'wiki',
      link: 'https://example.com/1',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    },
  ]);

  await fetchAll(wikiEnabledConfig);
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should remove duplicate contributions', async () => {
  const existingContributions = [
    {
      source: 'github-commit',
      type: 'commit',
      link: 'https://example.com/1',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(github.gather).mockResolvedValueOnce([
    {
      source: 'github-commit',
      type: 'commit',
      link: 'https://example.com/1',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    },
    {
      source: 'github-commit',
      type: 'commit',
      link: 'https://example.com/2',
      createdAt: new Date('2024-01-02T00:00:00.000Z'),
    },
  ]);

  const result = await fetchAll(config);
  expect(result.length).toBe(2);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string).length
  ).toBe(2);
});

test('should not write file if only key order and sort order differ', async () => {
  const existingContributions = [
    {
      link: 'https://example.com/1',
      source: 'wiki',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
    {
      link: 'https://example.com/2',
      source: 'wiki',
      createdAt: '2024-01-01T00:00:00.000Z',
    },
  ];
  loose(JSON.parse).mockReturnValueOnce(existingContributions);
  loose(wiki.gather).mockResolvedValueOnce([
    {
      source: 'wiki',
      link: 'https://example.com/2',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    },
    {
      source: 'wiki',
      link: 'https://example.com/1',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
    },
  ]);

  await fetchAll(wikiEnabledConfig);
  expect(fs.writeFile).not.toHaveBeenCalled();
});

const githubTagConfig = {
  ...config,
  github: {
    enabled: true,
    tagRules: [
      {
        pattern: /mozilla/i,
        tags: ['employed'],
        dateRange: { startDate: '2020-01-01' },
      },
    ],
  },
};

const githubContribution = {
  createdAt: '2021-01-01T00:00:00.000Z',
  description: 'Foo',
  link: 'https://github.com/mozilla/foo/pull/1',
  type: 'Created PR',
  source: 'github-pr-created',
};

test('should tag fetched contributions', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  loose(github.gather).mockResolvedValueOnce([githubContribution]);

  const result = await fetchAll(githubTagConfig);
  expect(result).toEqual([{ ...githubContribution, tags: ['employed'] }]);
});

test('should not add tags key if no rule matches', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  const old = { ...githubContribution, createdAt: '2019-01-01T00:00:00.000Z' };
  loose(github.gather).mockResolvedValueOnce([old]);

  const result = await fetchAll(githubTagConfig);
  expect(result).toEqual([old]);
  expect(result[0]).not.toHaveProperty('tags');
});

test('should retag saved contributions', async () => {
  const otherContribution = {
    ...githubContribution,
    link: 'https://github.com/other/foo/pull/1',
  };
  loose(JSON.parse).mockReturnValueOnce([
    githubContribution,
    { ...otherContribution, tags: ['stale'] },
  ]);

  await fetchAll(githubTagConfig);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(
    originalJSONParse(loose(fs.writeFile).mock.calls[0]?.[1] as string)
  ).toEqual([{ ...githubContribution, tags: ['employed'] }, otherContribution]);
});

test('should not write file if saved contributions are tagged already', async () => {
  loose(JSON.parse).mockReturnValueOnce([
    { ...githubContribution, tags: ['employed'] },
  ]);

  await fetchAll(githubTagConfig);
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should keep tags of contributions of a disabled source', async () => {
  const tagged = { ...githubContribution, tags: ['employed'] };
  loose(JSON.parse).mockReturnValueOnce([tagged]);

  const result = await fetchAll({ ...config, github: { enabled: false } });
  expect(result).toEqual([tagged]);
  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('should not tag private GitHub contributions', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  const privateContribution = { ...githubContribution, link: '' };
  loose(github.gather).mockResolvedValueOnce([privateContribution]);

  const result = await fetchAll(githubTagConfig);
  expect(result).toEqual([privateContribution]);
});

test('should tag Gerrit contributions with the rules of their instance', async () => {
  const gerritContribution = (link: string) => ({
    createdAt: '2021-01-01T00:00:00.000Z',
    description: 'Change',
    link,
    type: 'Commit',
    source: 'gerrit-commits',
  });
  const chromium = gerritContribution(
    'https://chromium.googlesource.com/chromium/src/+/abc'
  );
  const other = gerritContribution('https://gerrit.example.com/c/foo/+/1');
  const unknown = gerritContribution('https://unknown.example.com/c/foo/+/1');
  loose(JSON.parse).mockReturnValueOnce([
    chromium,
    { ...unknown, tags: ['kept'] },
  ]);
  loose(gerrit.gather).mockResolvedValueOnce([other]);

  const result = await fetchAll({
    ...config,
    gerrit: [
      {
        enabled: true,
        baseUrl: 'https://chromium-review.googlesource.com',
        repositoryBaseUrl: 'https://chromium.googlesource.com',
        tagRules: [{ tags: ['volunteer'] }],
      },
      {
        enabled: true,
        baseUrl: 'https://gerrit.example.com',
        tagRules: [{ tags: ['employed'] }],
      },
    ],
  });
  expect(result).toEqual([
    { ...chromium, tags: ['volunteer'] },
    { ...unknown, tags: ['kept'] },
    { ...other, tags: ['employed'] },
  ]);
});

test('should tag contributions of other sources without pattern', async () => {
  loose(JSON.parse).mockReturnValueOnce([]);
  const edit = {
    createdAt: '2021-01-01T00:00:00.000Z',
    description: 'Edit',
    link: 'https://www.openstreetmap.org/changeset/1',
    type: 'OpenStreetMaps Edit',
    source: osm.OSM_CATEGORY,
  };
  loose(osm.gather).mockResolvedValueOnce([edit]);

  const result = await fetchAll({
    ...config,
    osm: { enabled: true, tagRules: [{ tags: ['volunteer'] }] },
  });
  expect(result).toEqual([{ ...edit, tags: ['volunteer'] }]);
});

test('backfillGitHub should add backfilled contributions to the output file', async () => {
  const saved = {
    createdAt: '2022-03-01T00:00:00.000Z',
    source: 'discourse-posts',
    link: 'https://discourse.example/t/1',
  };
  const backfilled = {
    createdAt: new Date('2016-05-01'),
    source: 'github-commit',
    link: 'https://github.com/org/repo/commit/abc',
  };
  loose(JSON.parse).mockReturnValueOnce([saved]);
  loose(github.backfill).mockResolvedValueOnce([backfilled]);
  const options = { orgs: ['org'], startDate: '2016-01-01' };

  const result = await backfillGitHub(config, options);

  expect(github.backfill).toHaveBeenCalledWith(config, options, [saved]);
  expect(result).toStrictEqual([saved, backfilled]);
  expect(fs.writeFile).toHaveBeenCalledOnce();
  expect(
    JSON.parse(loose(fs.writeFile).mock.calls[0]?.[1] as string)
  ).toStrictEqual([
    saved,
    { ...backfilled, createdAt: '2016-05-01T00:00:00.000Z' },
  ]);
  // No other source is fetched
  expect(github.gather).not.toHaveBeenCalled();
  expect(discourse.gather).not.toHaveBeenCalled();
});

test('backfillGitHub should not write the file if nothing was backfilled', async () => {
  loose(JSON.parse).mockReturnValueOnce([{ source: 'github-commit' }]);

  await backfillGitHub(config, { orgs: ['org'] });

  expect(fs.writeFile).not.toHaveBeenCalled();
});

test('backfillGitHub should use passed contributions without output file', async () => {
  const passed = [{ createdAt: '2022-03-01', source: 'github-commit' }];
  const backfilled = { createdAt: '2016-05-01', source: 'github-commit' };
  loose(github.backfill).mockResolvedValueOnce([backfilled]);

  const result = await backfillGitHub({}, { orgs: ['org'] }, passed);

  expect(github.backfill).toHaveBeenCalledWith({}, { orgs: ['org'] }, passed);
  expect(result).toStrictEqual([...passed, backfilled]);
  expect(fs.readFile).not.toHaveBeenCalled();
});
