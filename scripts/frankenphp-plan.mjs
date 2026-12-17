import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptPhpBase, planFrankenphp } from './lib/publish.mjs';
import { inspectImage } from './lib/registry.mjs';
import { currentFromImage } from './lib/tags.mjs';
import { env, main, setOutput } from './lib/gha.mjs';

function movingBase(phpImage, movingTag) {
  const ref = `${phpImage}:${movingTag}`;
  const manifest = inspectImage(ref, '{{json .Manifest}}');
  if (manifest === null) return null;
  const config = inspectImage(`${phpImage}@${manifest.digest}`, '{{json .Image}}');
  return { digest: manifest.digest, phpVersion: currentFromImage(config, ['php']).php };
}

main(async () => {
  const publishes = JSON.parse(env('FP_PUBLISHES'));
  const builds = JSON.parse(env('FP_BUILDS'));
  const phpVersions = JSON.parse(env('PHP_VERSIONS'));
  const publishFlag = env('PUBLISH');
  if (publishFlag !== 'true' && publishFlag !== 'false') throw new Error(`PUBLISH が不正: '${publishFlag}'`);
  const publish = publishFlag === 'true';
  const recordDir = env('RECORD_DIR');
  const records = Object.fromEntries(phpVersions.flatMap((v) => {
    const f = join(recordDir, `${v}.json`);
    return existsSync(f) ? [[v, JSON.parse(readFileSync(f, 'utf8'))]] : [];
  }));
  const outDir = env('OUT_DIR');
  mkdirSync(outDir, { recursive: true });

  const planned = planFrankenphp({ publishes, phpVersions, records });
  const kept = new Set();
  for (const p of planned) {
    const base = p.base.source === 'own' ? { digest: p.base.digest, phpVersion: p.base.phpVersion } : movingBase(env('PHP_IMAGE'), p.movingTag);
    const accepted = acceptPhpBase(p, base, { publish });
    if (!accepted.use) {
      console.log(`::notice::${accepted.reason}。公開しない run なので、FrankenPHP のこの版は組まない（後で公開する run が組む）`);
      continue;
    }
    console.log(`php ${p.version}: ${p.base.source === 'own' ? 'この run でビルドした' : '移動タグの'} php の上に組む（${base.digest}、PHP ${base.phpVersion}）`);
    writeFileSync(join(outDir, `${p.version}.json`), JSON.stringify(base));
    kept.add(p.version);
  }
  const plannedVersions = new Set(planned.map((p) => p.version));
  for (const p of publishes) {
    if (!plannedVersions.has(p.version)) console.log(`::notice::php ${p.version} はタグを付けなかった（main が先へ進んでいる）ので、FrankenPHP もこの版は組まない`);
  }
  setOutput('publishes', publishes.filter((p) => kept.has(p.version)));
  setOutput('builds', builds.filter((b) => kept.has(b.version)));
});
