import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

function decodeState(json) {
  const state = JSON.parse(json);
  if (!state || !Array.isArray(state.records)) throw new Error('Invalid record file');
  return state;
}

export function localStore(blank) {
  const workDir = process.env.T04_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url));
  const file = resolve(workDir, 'live.json');
  async function read() {
    try {
      return decodeState(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return blank();
      throw error;
    }
  }

  return {
    read,
    async update(transform) {
      const current = await read();
      const updated = transform(current);
      if (updated === current) return current;
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.tmp`;
      await writeFile(temporary, JSON.stringify(updated, null, 2));
      await rename(temporary, file);
      return updated;
    },
  };
}

export function githubStore(blank) {
  const repo = process.env.T04_GITHUB_REPOSITORY;
  const branch = process.env.T04_GITHUB_BRANCH;
  const token = process.env.T04_GITHUB_TOKEN;
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !branch || !token) {
    throw new Error('GitHub storage environment variables are missing or invalid');
  }
  const repoUrl = `https://api.github.com/repos/${repo}`;
  const contentUrl = `${repoUrl}/contents/records/live.json`;
  const readUrl = `${contentUrl}?${new URLSearchParams({ ref: branch })}`;

  function githubFetch(url, method, body) {
    return fetch(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Cache-Control': 'no-cache',
      },
      body: body && JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  }

  async function load() {
    const response = await githubFetch(readUrl, 'GET');
    if (response.status === 404) {
      const ref = branch.split('/').map(encodeURIComponent).join('/');
      const branchResponse = await githubFetch(`${repoUrl}/git/ref/heads/${ref}`, 'GET');
      if (!branchResponse.ok) throw new Error(`GitHub branch lookup returned ${branchResponse.status}`);
      return { state: blank(), sha: null };
    }
    if (!response.ok) throw new Error(`GitHub read returned ${response.status}`);
    const file = await response.json();
    if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.sha !== 'string') {
      throw new Error('GitHub record file is not readable');
    }
    return { state: decodeState(Buffer.from(file.content, 'base64').toString('utf8')), sha: file.sha };
  }

  return {
    read: async () => (await load()).state,
    async update(transform) {
      let current = await load();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const updated = transform(current.state);
        if (updated === current.state) return current.state;
        const response = await githubFetch(contentUrl, 'PUT', {
          message: 'Update Seoul temperature records',
          content: Buffer.from(`${JSON.stringify(updated, null, 2)}\n`, 'utf8').toString('base64'),
          branch,
          ...(current.sha ? { sha: current.sha } : {}),
        });
        if (response.ok) return updated;
        if (response.status !== 409 && (response.status !== 422 || current.sha)) {
          throw new Error(`GitHub update returned ${response.status}`);
        }
        // Another request can create or modify the file after this request reads it.
        const latest = await load();
        if (response.status === 422 && !latest.sha) throw new Error('GitHub rejected record file creation');
        current = latest;
      }
      throw new Error('GitHub record update repeatedly conflicted');
    },
  };
}
