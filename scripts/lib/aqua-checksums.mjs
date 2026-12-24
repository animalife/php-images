import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const CHECKSUM_FILES = [
  { config: '.github/aqua.yaml', artifactPath: 'aqua-checksums.json', repoPath: '.github/aqua-checksums.json' },
  { config: '.github/aqua-ci/aqua.yaml', artifactPath: 'aqua-ci/aqua-checksums.json', repoPath: '.github/aqua-ci/aqua-checksums.json' },
];

// update-checksum は既存のエントリの値を取り直さないので、ファイルを消してから全エントリを作り直す
// （2026-11-26、aqua v2.66.1。既存の checksum を 1 文字変えて update-checksum --prune しても元に戻らない）。
// -a はグローバル設定のパッケージまで書き込むので付けない。
//
// update-checksum は registry に無いパッケージを ERR のログだけで飛ばし、checksum が欠けたまま 0 で終わる。
// 解決できないパッケージがあれば 0 以外で終わる install --only-link（設定のパッケージ本体は取らない）で確かめる
// （2026-12-24、aqua v2.66.2。registry v4.608.0 に無い jdx/arbitre を packages に書いて両方を実行すると再現する）。
export function regenerateChecksums({ cwd, exec = execFileSync }) {
  for (const { repoPath } of CHECKSUM_FILES) rmSync(join(cwd, repoPath), { force: true });
  for (const { config } of CHECKSUM_FILES) {
    const options = { cwd, env: { ...process.env, AQUA_CONFIG: config }, stdio: 'inherit' };
    exec('aqua', ['update-checksum', '--prune'], options);
    exec('aqua', ['install', '--only-link'], options);
  }
}

export function stageChecksums({ cwd, outDir }) {
  for (const { repoPath, artifactPath } of CHECKSUM_FILES) {
    if (!lstatSync(join(cwd, repoPath)).isFile()) throw new Error(`${repoPath} が通常のファイルではない`);
    mkdirSync(dirname(join(outDir, artifactPath)), { recursive: true });
    copyFileSync(join(cwd, repoPath), join(outDir, artifactPath));
  }
}

// git diff --exit-code は使わない。index から消えて untracked で作り直されたファイルを差分として拾わない。
export function dirtyChecksums({ cwd }) {
  return execFileSync('git', ['status', '--porcelain', '--', ...CHECKSUM_FILES.map((f) => f.repoPath)], { cwd, encoding: 'utf8' });
}

export const MAX_CHECKSUM_FILE_BYTES = 1024 * 1024;

const ARTIFACT_DIRECTORIES = new Set(['aqua-ci']);

export function listArtifactEntries(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap((dirent) => {
    const path = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`;
    const stat = lstatSync(join(root, path));
    const kind = stat.isSymbolicLink() ? 'symlink' : stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other';
    const entry = { path, kind, size: stat.size };
    return kind === 'directory' ? [entry, ...listArtifactEntries(root, path)] : [entry];
  });
}

export function checkArtifactEntries(entries) {
  const expected = new Set(CHECKSUM_FILES.map((f) => f.artifactPath));
  const seen = new Set();
  for (const { path, kind, size } of entries) {
    if (kind === 'directory' && ARTIFACT_DIRECTORIES.has(path)) continue;
    if (kind !== 'file') throw new Error(`artifact の ${path} が通常のファイルではない（${kind}）`);
    if (!expected.has(path)) throw new Error(`artifact に想定外のファイル ${path} がある`);
    if (size > MAX_CHECKSUM_FILE_BYTES) throw new Error(`artifact の ${path} が上限 ${MAX_CHECKSUM_FILE_BYTES} バイトを超える（${size}）`);
    seen.add(path);
  }
  for (const path of expected) {
    if (!seen.has(path)) throw new Error(`artifact に ${path} が無い`);
  }
}

const ENTRY_KEYS = ['algorithm', 'checksum', 'id'];

export function parseChecksumsFile(content) {
  const data = JSON.parse(content.toString('utf8'));
  if (data === null || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).join() !== 'checksums' || !Array.isArray(data.checksums)) {
    throw new Error('aqua-checksums.json は checksums の配列だけを持つオブジェクトでなければならない');
  }
  for (const entry of data.checksums) {
    const ok = entry !== null && typeof entry === 'object'
      && Object.keys(entry).sort().join() === ENTRY_KEYS.join()
      && ENTRY_KEYS.every((k) => typeof entry[k] === 'string')
      && /^[0-9A-Fa-f]+$/.test(entry.checksum);
    if (!ok) throw new Error(`aqua-checksums.json の要素の形が違う: ${JSON.stringify(entry)}`);
  }
  return data;
}

export function gitBlobSha(content) {
  return createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');
}

// contents API は symlink の先が通常のファイルだと、その先の中身を type: file で返して symlink であることを隠す。
// mode を見るため、親ディレクトリの tree の entries を読む。
export const HEAD_TREES_QUERY = `query($owner: String!, $name: String!, $github: String!, $aquaCi: String!) {
  repository(owner: $owner, name: $name) {
    github: object(expression: $github) { __typename ... on Tree { entries { name mode oid } } }
    aquaCi: object(expression: $aquaCi) { __typename ... on Tree { entries { name mode oid } } }
  }
}`;

export function headTreesVariables({ owner, name, headSha }) {
  return { owner, name, github: `${headSha}:.github`, aquaCi: `${headSha}:.github/aqua-ci` };
}

const MODE_TYPES = new Map([
  [0o100644, 'file'],
  [0o100755, 'file'],
  [0o120000, 'symlink'],
  [0o160000, 'submodule'],
  [0o040000, 'dir'],
]);

const TREE_ALIASES = { '.github': 'github', '.github/aqua-ci': 'aquaCi' };

export function headEntriesFromTrees(repository) {
  const entries = {};
  for (const { repoPath } of CHECKSUM_FILES) {
    const slash = repoPath.lastIndexOf('/');
    const dir = repoPath.slice(0, slash);
    const tree = repository[TREE_ALIASES[dir]];
    if (tree?.__typename !== 'Tree') throw new Error(`head の ${dir} がディレクトリではない`);
    const entry = tree.entries.find((e) => e.name === repoPath.slice(slash + 1));
    entries[repoPath] = entry === undefined ? null : { type: MODE_TYPES.get(entry.mode) ?? `mode ${entry.mode.toString(8)}`, sha: entry.oid };
  }
  return entries;
}

export function planAdditions(files, headEntries) {
  const additions = [];
  for (const { repoPath, content } of files) {
    const head = headEntries[repoPath] ?? null;
    if (head !== null && head.type !== 'file') throw new Error(`head の ${repoPath} が通常のファイルではない（${head.type}）`);
    if (head !== null && head.sha === gitBlobSha(content)) continue;
    additions.push({ path: repoPath, contents: content.toString('base64') });
  }
  return additions;
}

export function buildCommitInput({ repo, branch, headline, expectedHeadOid, additions }) {
  if (!/^[0-9a-f]{40}$/.test(expectedHeadOid)) throw new Error(`expectedHeadOid が SHA ではない: '${expectedHeadOid}'`);
  return {
    branch: { repositoryNameWithOwner: repo, branchName: branch },
    message: { headline },
    expectedHeadOid,
    fileChanges: { additions },
  };
}

export async function commitChecksums({ artifactDir, repo, branch, headSha, graphql }) {
  checkArtifactEntries(listArtifactEntries(artifactDir));
  const files = CHECKSUM_FILES.map(({ artifactPath, repoPath }) => {
    const content = readFileSync(join(artifactDir, artifactPath));
    parseChecksumsFile(content);
    return { repoPath, content };
  });

  const [owner, name] = repo.split('/');
  const trees = await graphql(HEAD_TREES_QUERY, headTreesVariables({ owner, name, headSha }));
  const additions = planAdditions(files, headEntriesFromTrees(trees.repository));
  if (additions.length === 0) return { committed: false };

  const data = await graphql(
    `mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid url } } }`,
    { input: buildCommitInput({ repo, branch, headline: 'chore(deps): aqua-checksums.json を作り直す', expectedHeadOid: headSha, additions }) },
  );
  return { committed: true, url: data.createCommitOnBranch.commit.url, paths: additions.map((a) => a.path) };
}
