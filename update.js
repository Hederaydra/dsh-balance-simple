/**
 * Host-side update check against the public GitHub repository.
 *
 * Only the public main-branch package.json is read. No account credentials,
 * local configuration, or personal data are sent. The response is reduced to
 * version comparison facts before reaching the browser.
 */
import { StatusError } from './usage.js';

export const REPOSITORY_URL = 'https://github.com/Hederaydra/dsh-balance-simple';
export const UPDATE_MANIFEST_URL = 'https://api.github.com/repos/Hederaydra/dsh-balance-simple/contents/package.json?ref=main';
const UPDATE_TIMEOUT_MS = 10_000;
const USER_AGENT = 'dsh-balance-simple-updater';

function isObject(value) {
  return value !== null && typeof value === 'object';
}

/**
 * Parse a strict SemVer 2.0 version with an optional leading `v` and optional
 * build metadata. Returns null for malformed versions.
 *
 * @param {unknown} value
 * @returns {{ major: number, minor: number, patch: number, prerelease: string[] } | null}
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  if (match === null) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1; // release > prerelease
  if (right.length === 0) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) {
      const difference = BigInt(a) - BigInt(b);
      if (difference !== 0n) return difference < 0n ? -1 : 1;
      continue;
    }
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * Compare two SemVer strings. Throws StatusError('protocol') on malformed input.
 *
 * @param {string} left
 * @param {string} right
 * @returns {-1|0|1}
 */
export function compareSemver(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) throw new StatusError('protocol');
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/**
 * Extract the package.json document from either GitHub's contents API response
 * (base64 content) or a direct JSON manifest.
 *
 * @param {unknown} payload
 * @returns {object}
 */
export function parseRemoteManifest(payload) {
  if (!isObject(payload)) throw new StatusError('protocol');
  if (typeof payload.version === 'string') return payload;
  if (payload.encoding !== 'base64' || typeof payload.content !== 'string') {
    throw new StatusError('protocol');
  }
  let text;
  try {
    text = Buffer.from(payload.content.replace(/\s+/g, ''), 'base64').toString('utf8');
  } catch {
    throw new StatusError('protocol');
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    throw new StatusError('protocol');
  }
  if (!isObject(manifest) || typeof manifest.version !== 'string') throw new StatusError('protocol');
  return manifest;
}

/**
 * Check the public repository manifest and compare it with this package.
 *
 * @param {{
 *   currentVersion: string,
 *   fetchImpl?: typeof fetch,
 *   now?: Date,
 *   manifestUrl?: string,
 *   repositoryUrl?: string
 * }} options
 * @returns {Promise<{
 *   ok: true,
 *   currentVersion: string,
 *   latestVersion: string,
 *   updateAvailable: boolean,
 *   releaseUrl: string,
 *   checkedAt: string
 * }>}
 */
export async function collectUpdateCheck({
  currentVersion,
  fetchImpl = fetch,
  now = new Date(),
  manifestUrl = UPDATE_MANIFEST_URL,
  repositoryUrl = REPOSITORY_URL,
} = {}) {
  if (parseVersion(currentVersion) === null) throw new StatusError('internal');

  let response;
  try {
    response = await fetchImpl(manifestUrl, {
      method: 'GET',
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(UPDATE_TIMEOUT_MS),
    });
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new StatusError('timeout');
    }
    throw new StatusError('network');
  }
  if (!response.ok) {
    try { await response.body?.cancel(); } catch { /* ignore */ }
    throw new StatusError('upstream');
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new StatusError('protocol');
  }
  const manifest = parseRemoteManifest(payload);
  const latestVersion = manifest.version;
  if (parseVersion(latestVersion) === null) throw new StatusError('protocol');
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
  return {
    ok: true,
    currentVersion,
    latestVersion,
    updateAvailable,
    releaseUrl: repositoryUrl,
    checkedAt: now.toISOString(),
  };
}
