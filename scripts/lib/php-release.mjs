import { randomUUID } from 'node:crypto';

const STABLE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function assertStableVersion(version) {
  if (!STABLE_RE.test(version ?? '')) throw new Error(`版が x.y.z の形ではない: '${version}'`);
}

export function releaseUrl(version) {
  assertStableVersion(version);
  // php.net の CDN は「Unknown version」の応答も max-age=2592000 でキャッシュし、公開後も返し続ける。リクエストの
  // Cache-Control: no-cache は無視され、クエリを変えたときだけオリジンに届く（2026-12-17、curl -sD - で
  // cdn-cache が HIT / MISS のどちらになるかを見て確認）。
  return `https://www.php.net/releases/index.php?json&version=${version}&nocache=${randomUUID()}`;
}

export function parseRelease(json, version) {
  if (json === null || typeof json !== 'object') throw new Error('php.net の応答が JSON オブジェクトではない');
  if ('error' in json) return null;
  if (json.version !== version) throw new Error(`php.net の応答の version が ${version} ではない: ${json.version}`);
  if (!Array.isArray(json.source)) throw new Error('php.net の応答に source の配列が無い');
  return { version: json.version, source: json.source };
}

export async function waitForRelease({
  version, interval, deadline, now, sleep, fetchJson, log, assetsReady = async () => true,
}) {
  let lastError = null;
  for (;;) {
    try {
      const release = parseRelease(await fetchJson(releaseUrl(version)), version);
      lastError = null;
      if (!release) {
        log(`PHP ${version} はまだ公開されていない`);
      } else if (await assetsReady(release)) {
        return { status: 'found', release };
      } else {
        log(`PHP ${version} のリリース情報はあるが tarball / 署名をまだ取得できない`);
      }
    } catch (e) {
      lastError = e;
      log(`php.net の確認に失敗: ${e.message}`);
    }
    const left = deadline - now();
    if (left <= 0) return lastError ? { status: 'error', message: lastError.message } : { status: 'timeout' };
    await sleep(Math.min(interval, left));
  }
}

export function finishWait(result, version) {
  if (result.status === 'found') return result.release;
  if (result.status === 'timeout') throw new Error(`PHP ${version} は期限までに公開されなかった。versions.json は上げていない`);
  throw new Error(`期限までに php.net を確認できなかった: ${result.message}`);
}
