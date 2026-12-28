# php-images

docker-library/php と FrankenPHP を、上流と同じ手順でこのリポジトリでビルドして GHCR に公開する。

PHP のセキュリティリリースの夜に、上流の FrankenPHP イメージ（`dunglas/frankenphp`）を待たずに、
php.net での公開からそのままパッチ入りのイメージを作るためのリポジトリ。中身は上流のビルド手順だけで、秘密は持たない。

## イメージ

| イメージ | タグ | 例 |
|---|---|---|
| `ghcr.io/animalife/php-images/php` | `<PHP 版>-<variant>-<os>`、追うタグと同名の移動タグ | `8.6.0-cli-trixie`, `8.6-cli-trixie` |
| `ghcr.io/animalife/php-images/frankenphp` | `<FrankenPHP 版>-php<PHP 版>-<os>`、移動タグ `php<minor>-<os>` | `1.14.0-php8.6.0-trixie`, `php8.6-trixie` |

- linux/amd64 と linux/arm64 のマルチアーキ。FrankenPHP は上流の `runner` ターゲットだけをビルドする
- 各アーキの container-structure-test（`tests/`）と版の一致を検査してからタグを付ける
- 公開した index には GitHub の artifact attestation（SLSA build provenance）を付ける。消費側が固定している digest で確かめる

  ```sh
  gh attestation verify oci://ghcr.io/animalife/php-images/frankenphp@sha256:<index の digest> \
    --repo animalife/php-images \
    --signer-workflow animalife/php-images/.github/workflows/build.yml \
    --source-ref refs/heads/main \
    --deny-self-hosted-runners
  ```

  attestation はマルチアーキの index の digest にだけ付く。アーキごとの manifest の digest を渡すと verify は失敗する。
  消費側はこの検証（`--source-ref refs/heads/main` と `--signer-workflow`）を必ず通す前提にする。これで確かめられるのは
  「main の build.yml が作った」ことまでで、main の中身は書き込み権限者（collaborator）を信頼している。PR のレビューは
  必須にしていないので、書き込み権限者は PR で ci.yml や build.yml そのものを書き換えてマージできる。
  environment `ghcr-publish` も誤操作のガードで、書き込み権限者がブランチ上で外せば GHCR には書ける。
  将来レビューを必須にするなら、夜のジョブの App のトークン（pull-requests: write）が承認の抜け道にならないか（App が
  PR を作り、同じ App や別の経路で承認できないか）を合わせて確かめる

- 固定タグも、同じ版のまま作り直すと指す先が変わる。pin が動く push（親イメージ `baseImages` や `officialDigest` の更新など）や
  手動の dispatch で再ビルドすると、同じ `8.6.0-cli-trixie` / `1.14.0-php8.6.0-trixie` が新しい digest を指す。
  内容を固定したいときは digest で参照する
- 公開するのは main の push の run（と、復旧用の版を指定しない workflow_dispatch）だけ。push の run でも公開するのは pin が動いたときだけで、ビルドの入力だけの変更では公開しない（「普段: Renovate の更新 PR のマージ」の節を参照）。ただし差分の基準（最後に成功した push run の commit）が見つからないか履歴に無いときは、全版をビルドして公開する。ビルドする PHP の版は常に
  `versions.json` の pin で、run は commit 順に直列で走る（build.yml の concurrency）。
  - この run の `versions.json` と main の先端の `versions.json` が、そのイメージに関わる pin（php では `baseImages.php` と
    その版の設定（`officialDigest` を含む）、FrankenPHP ではそれに `baseImages.frankenphp` と `frankenphp` を足したもの）で
    一致しなければ、タグを付けずに成功で終える（main の先の commit の run が組み直す）。
    再実行（Re-run）した run は、pin が古いかどうかに関わらず公開せずに失敗にする（古いアーカイブで、後から公開された
    同じ版の中身を上書きしうるため）。成功済みの run を Re-run しても何も公開しない。復旧は版を指定しない dispatch で行う。
    php をこの理由でタグなしにした版は、FrankenPHP もその版は組まない（失敗にはしない）。
    後続の run は main への push で起きることを前提にしている。`[skip ci]` などでワークフローが起きない push だと
    組み直されないので、そのときは版を指定しない workflow_dispatch で全部ビルドし直す
  - それ以外は、固定タグと移動タグを付ける（`scripts/lib/publish.mjs`）
- `staging-*` タグは attestation を付ける前の一時置き場で、使わない

## 設定: versions.json

ビルドする版は `versions.json` の 1 ファイルで決まる。

- `php.<minor>`: ビルドする PHP の版を、パッチ付きの公式 `php` イメージのタグ（`officialTag`、例 `8.6.0-cli-trixie`）で持つ。
  FrankenPHP は ZTS の PHP を前提にするので、8.6 以上は `cli`、8.5 以下は `zts`（上流の docker-bake.hcl の
  `php_base_variant` と同じ。食い違うとビルドが止まる）。`officialDigest` はそのタグの公式イメージの digest。
  - `officialDigest` はビルドのきっかけで、内容は固定しない。ビルドする Dockerfile はビルドした時点の `library/php` から取る:
    パッチ付きのタグがあればその `GitCommit` / `Directory`、無ければ（official がまだ追いついていない、またはすでに先へ進んで
    パッチ付きのタグが消えた）移動タグ（`8.6-cli-trixie`）のものを取り、php.net の情報で `PHP_VERSION` / `PHP_URL`・`PHP_ASC_URL` /
    `PHP_SHA256` だけを pin の版に差し替える（上げる方向にも下げる方向にも）。`GPG_KEYS` と `.asc` の署名検証は上流のまま残す。
    取った Dockerfile の `PHP_VERSION` が pin と一致しなければ止まる。`GitCommit` が docker-library/php の既定ブランチから
    到達できない（fork ネットワークの commit など）ときも止まる
  - `officialDigest` は `null` でもよい。夜のジョブが版だけを上げたとき（公式イメージがまだ無い）にこうなる。
    公式イメージが出たら Renovate が digest を埋める PR（pinDigest）を作る。CI とビルドは上の取り方で `null` のまま通る
- `frankenphp`: 上流のタグと commit。Renovate が両方を同時に更新し（patch は自動マージ、minor 以上は手動）、ビルドはタグが commit を指しているかを確かめる
- `baseImages`: 上流の Dockerfile がタグだけで参照する親イメージ（docker-library/php の `FROM debian:trixie-slim`、
  FrankenPHP の bake の `golang-base` や `# syntax=docker/dockerfile:1` など）の digest。`php` と `frankenphp` に分けて持つ。
  上流の Dockerfile は書き換えず、名前付きコンテキスト（`--build-context` / bake の `contexts`）と `BUILDKIT_SYNTAX` で差し替える。
  取得した Dockerfile や bake の定義が pin の無いイメージを参照していたらビルドを止める（上流が親イメージを変えたら、ここに足して直す）。
  Renovate が digest だけを更新する
- `platforms`: プラットフォームとランナー。組は `linux/amd64` = `ubuntu-24.04`、`linux/arm64` = `ubuntu-24.04-arm` だけを受け付ける
  （存在しないラベルで公開のキューが詰まらないように）。上げるときは `scripts/lib/plan.mjs` の許可リストとワークフローの
  `runs-on` も手で揃える（Renovate はランナーのメジャー更新を提案しない）

### digest 固定が及ばない入力

上流の Dockerfile は書き換えないので、次はビルドのたびにその時点のものを取る。同じ pin でも中身が変わりうる。

- FrankenPHP の Dockerfile が取る `install-php-extensions`（mlocati/docker-php-extension-installer の `releases/latest`、checksum の検査なし）
- FrankenPHP の Dockerfile が取る e-dant/watcher（GitHub の `releases/latest` の tarball、checksum の検査なし）
- どちらの Dockerfile も行う `apt-get update` / `apt-get install` の Debian パッケージ
- 上のものはアーキごとのジョブがそれぞれ別の時刻に取るので、1 つの index の中でも amd64 と arm64 で中身が食い違うことがある
- php のソース（php.net の tarball）は版と `PHP_SHA256` で固定され、`.asc` の署名も検査される。Go のモジュールは上流の `go.sum` で検査される

### 版を足す

`php` に項目を足すだけでよい。例えば 8.5 なら:

```json
"8.5": {
  "os": "trixie",
  "officialTag": "8.5.13-zts-trixie",
  "officialDigest": "sha256:<docker buildx imagetools inspect php:8.5.13-zts-trixie の digest>"
}
```

## ビルドの経路

ワークフローは `.github/workflows/build.yml` の 1 本で、php → FrankenPHP を同じ run の中でつなぐ。

### 普段: Renovate の更新 PR のマージ

Renovate が `versions.json` を更新する PR は次のとおり。冷却は消費側で行う。

- php の版の更新: 公式イメージにパッチ版が出ると `officialTag` を `8.6.0-cli-trixie` → `8.6.1-cli-trixie` に上げ、digest も入れる
  （minor ごとに別の PR）。自動マージ
- php の digest の更新: 同じ版の公式イメージが作り直されると `officialDigest` だけを更新する（debian の更新など）。
  `null` を埋める pinDigest も同じ扱い。自動マージ
- 親イメージ（`baseImages`）の digest の更新: 自動マージ。CI の smoke build と親イメージの pin の検査を通る
- FrankenPHP の更新（`frankenphp` のタグと commit）: patch は自動マージ（Caddy や Go のセキュリティ修正が入るため）、
  minor 以上は手動マージ。CI の smoke build が、その PR の pin で FrankenPHP を組む

main への push で、差分のあった版の php をビルドし、続けて FrankenPHP をビルドする。

- FrankenPHP の pin だけが変わったときは php のビルドを飛ばし、現行の php の移動タグ（版が pin と一致することを確かめる）の上に組む
- `baseImages.php` が変わったら php と FrankenPHP を、`baseImages.frankenphp` だけなら FrankenPHP を全版ビルドし直す
- ワークフロー・スクリプト・テスト定義・aqua・Node の版など、ビルドの入力だけが変わった push（`versions.json` の pin は動いていない）では、
  全版をビルドして検査（container-structure-test など）まで走らせ、公開（タグ付け・attestation）はしない。上流が動いていないのに公開すると、
  中身が同じでも digest が変わって消費側に無意味な更新が届くため。FrankenPHP はこの run の php ではなく、現行の php の移動タグの上に組む。
  これらの変更を中身に反映したいときは、下の「全部ビルドし直す」で手動で起動する。pin の変更と重なった push は、pin が動いた版だけを組んで公開する（pin が動いていない版は、その push の新しい入力では検査されない。
  入力の変更を pin の変更と同じ commit に混ぜない）。
  pin を動かした commit の後にビルドの入力の修正が積まれ、先の run が修正前の入力で公開した場合、後の run は pin の差分が無く公開しないので、
  その修正は手動の「全部ビルドし直す」まで公開物に反映されない

### 予告がある夜: 版を指定して待つ

```sh
gh workflow run build.yml -R animalife/php-images -f php-version=8.6.1
```

この run は自分では公開しない。

1. php.net で 8.6.1 が公開される（リリース情報に載り、tarball と署名が取れる）まで 3 分おきに確かめる。
   約 5 時間 45 分のうちに公開されなければ run を失敗にする（翌朝に緑を見て済んだと誤解しないように）
2. 公開されたら、その時点の main から `versions.json` の 8.6 を `8.6.1-cli-trixie`（`officialDigest` は `null`）に上げる PR を作り、
   auto-merge を有効にする（チェックが通ればマージキューに入る）。待っている間に main が進んでいても、PR は最新の main から作る
3. 以降は普段の経路: PR の CI（php.net の情報で差し替えた Dockerfile の smoke build を含む）→ マージ → main の push の run が公開する
4. この run は PR がマージされるまで見届ける（watch-bump）。4 時間以内にマージされない・PR が閉じられた・チェックが失敗した・
   auto-merge が外れたまま（マージキューに入っていない状態が 3 回続けて見えた）ときは run を失敗にする。App が作った PR の失敗は
   App にしか通知されないので、run の失敗と Issue に変えるため。マージキューに入っている間は待つ。権限不足などの恒久的な
   エラーは待たずに失敗にし、5xx・rate limit（429 と、rate limit を示す 403）・ネットワークの一時的なエラーだけ再試行する
   - 閉じられた・conflict のときでも、main の `versions.json` がすでにその版以上なら（official が追いついて Renovate の
     patch PR が先にマージされたなど）成功にし、残った PR を閉じて枝を消す
   - main がまだその版未満で conflict した（同じ minor の digest 更新が先に入ったなど）ときは、同じ版で build.yml を
     dispatch し直して成功で終える。新しい run は php.net の確認がすぐ済み、bump が conflict した PR を閉じて最新の main から
     作り直す。作り直した直後などで PR の mergeable が計算中（UNKNOWN）なら、bump は確定するまで待って読み直す（15 秒おき、
     最大 10 回。確定しなければ見届けに進み、auto-merge が外れていれば有効にし直す。待つ間にマージされた・閉じられた PR は
     state で見分ける）。立て直しは 3 回まで（`redispatch-count` で数える）で、上限に達したら失敗にする。新しい run が失敗したときに
     人へ届くのは Issue だけ（下の「失敗したとき」）
5. 公式イメージが 8.6.1 を出すと、Renovate が `officialDigest` を埋める PR を作り、push の run が official の Dockerfile で組み直す

- main がすでに 8.6.1 以上なら何もせずに成功する。そのとき 8.6.1 の PR が開いていれば閉じて枝を消す（Renovate に先を越された夜の PR）
- 同じ版の PR がすでに開いていれば、auto-merge が外れていないかを確かめ（外れていれば有効にし直す）、見届けに進む
- 前回の失敗で枝だけが残っていれば、消してから作り直す（force での付け替えは、枝の ruleset で禁止されうるので使わない）
- main の ruleset（必須チェックとマージキュー）が無いと auto-merge を有効にできず、その旨のエラーで失敗する。ruleset を入れてから使う
- PR は専用の GitHub App のトークンで作る（GITHUB_TOKEN で作った PR では CI が起きないため）。コミットは署名が必須なので、
  git push ではなく GitHub が署名する API（createCommitOnBranch）で作る
- 待機中も普段のビルドは止まらない（夜のジョブは版ごとに別の concurrency グループ。同じ版の run が占有するのは最大約 10 時間）

### 失敗したとき

main の run でどれかのジョブが失敗・取り消しになると Issue を作る（同じタイトルの Issue が開いていればコメントを足す）。
Issue は push・復旧と夜のジョブで分ける。

人に確実に届くのはこの Issue だけで、リポジトリを Watch しておく前提にする。GitHub の run の失敗の通知は run を起動した
actor にしか行かないので、人が直接 dispatch した run の失敗はその人に届くが、マージキュー経由の push の run（actor は
マージした人や Renovate の bot）と、立て直しで起動した run（actor は GITHUB_TOKEN の bot）の失敗は、通知では届かない。

- push か版を指定しない dispatch の失敗: 「build ワークフローが main で失敗している」。その後、公開を伴う run（pin が動く push か
  版を指定しない dispatch）が成功すると、コメントを残して閉じる。ビルドの入力だけの push（検査のみで公開しない run）が成功しても閉じず、
  コメントを残すだけにする（公開の経路が未確認のため）。README だけの push は build.yml の run を起こさない
- 夜のジョブの失敗: 「夜のジョブが PHP 8.6.1 を上げられていない」（版ごと）。main の `versions.json` がその版以上になり、
  公開を伴う run が成功すると、コメントを残して閉じる（無関係な push の成功では閉じない）。人が閉じてもよい

- 夜のジョブ（版を指定した dispatch）は、同じ版を指定して dispatch し直す。PR を作る前に落ちていても、作った後でも、重ねて走らせて問題ない
  （同じ版の PR があるか main がすでにその版なら何もしない）
- 夜の PR のチェックが一時的に落ちた（php.net の取得失敗など）ときは、dispatch し直しても PR のチェックは走り直さない。
  PR のチェックを手で再実行するか、PR を閉じてから同じ版で dispatch し直す
- push の run は Re-run せず、版を指定しない workflow_dispatch を main で走らせて直す（再実行した run は公開せずに失敗する）。
  push の差分の基準は「最後に成功した push run」なので、失敗した変更は次の push の run にも含まれる
- artifact は JSON が 7 日、FrankenPHP の OCI アーカイブが 3 日で消える

### 全部ビルドし直す

```sh
gh workflow run build.yml -R animalife/php-images
```

公開の経路（php-publish・frankenphp-publish のジョブ、`.github/actions/publish-image`、`scripts/publish-tags.mjs`、`actions/attest` など）を直した push の run は、
pin が動かない限り公開ジョブを動かさない。マージ後にこれで手動で起動し、公開まで通ることを確かめる。

## 初回の Actions 実行で確かめること

最初のビルドを走らせる前に、environment `ghcr-publish` を作り、デプロイブランチを main に限っておく。
packages: write を持つジョブ（php-build・php-publish・frankenphp-push・frankenphp-publish）がこの environment を使う。
作る前に走らせると、GitHub が制限なしの environment を自動で作ってしまい、ブランチから dispatch した run も GHCR に書ける。

夜のジョブには次が要る（デプロイブランチを main に限った environment `version-bump` を、bump ジョブが使う）。

- GitHub App（php-images だけにインストール。権限は Contents: write、Pull requests: write、Metadata: read）。
  bump は App のトークンで PR の state・mergeable・autoMergeRequest・isInMergeQueue だけを読む（Checks / Commit statuses の
  権限が要る statusCheckRollup は、GITHUB_TOKEN で見届ける watch-bump だけが読む）
- repository variable `VERSION_BUMP_APP_CLIENT_ID`: App の Client ID（空ならトークンを作る前に止まる）
- App の workload federation のポリシー 2 つ（App の設定の Credentials → Workload federation）。App のトークンは秘密鍵ではなく
  GitHub Actions の OIDC で取るので、App は org が所有する private なものにする。どちらも repository は php-images、
  branch は main にし、Additional claims で `environment_node_id` を environment `version-bump` の node ID に限る
  （`gh api repos/animalife/php-images/environments/version-bump --jq .node_id`。`environment` の claim はフォームが受け付けない）。
  workflow のファイル名を変えるときと environment を作り直すときは、ポリシーも変える
  - workflow `build.yml`、event `workflow_dispatch`（bump ジョブ）
  - workflow `update-aqua-checksum.yml`、event `pull_request_target`（commit ジョブ）
- 同じ App と environment を、update-aqua-checksum の commit ジョブも使う（Renovate の aqua の PR に、createCommitOnBranch で
  aqua-checksums.json のコミットを積むので Contents: write を使う）
- update-aqua-checksum の `pull_request_target` を許可する Actions policy。public リポジトリでは `pull_request_target` が
  既定で止められ、run がジョブを作らずに `startup_failure` で終わる。workflow を `.github/workflows/update-aqua-checksum.yml`
  に絞り、ルール `restrict_action_events` の `allowed_events` を `pull_request_target` にした policy を作る
  （REST の `POST /repos/{owner}/{repo}/actions/policies`。作ったものは `https://github.com/{owner}/{repo}/settings/actions/rules/{id}` で見られる）
- リポジトリの「Allow auto-merge」と、main の ruleset のマージキュー（PR の auto-merge がキューに入るため）
- App の権限で、auto-merge の有効化とマージキューへの投入ができるか（Contents / Pull requests の write で足りるか、
  `merge_queues` の権限も要るか）は、初回の夜のジョブで確かめる

org の設定で、Actions（GITHUB_TOKEN）から GHCR に新しいパッケージを作れるかを確かめておく（パッケージの作成を
メンバーに限る設定などがあると、最初の push が失敗する）。

初回の公開のあと、GHCR のパッケージ（`php-images/php` と `php-images/frankenphp`）は private で作られる。
パッケージの Package settings → Danger Zone → Change visibility で public にする。消費側のリポジトリから読めることも確かめる。

手元では確かめられなかったもの。

- 最初の PR で CI の所要時間（PR の CI と merge_group の CI で、php と FrankenPHP を一から組む）を測り、見届けの期限
  （4 時間）と、ruleset のマージキューの status check timeout（120 分の予定）が足りるかを見直すこと
- マージキューに入っている PR について、GITHUB_TOKEN で `isInMergeQueue` と `autoMergeRequest` が正しく読めること

- environment `ghcr-publish` のデプロイブランチの制限で、main 以外からの run の公開ジョブが止まること
- マージキュー（merge_group）で ci.yml が走り、`CI Gate` が成功すること
- run 全体の `concurrency.queue: max` が効き、push の run が commit 順に直列で走ること
- 夜のジョブが PR を作り（App のトークン、createCommitOnBranch の署名付きコミット）、auto-merge がマージキューに入ること
- Renovate が `officialDigest: null` を埋める pinDigest の PR を、`versions.json` の書式を崩さずに作ること
- `uses: $/.github/actions/publish-image` で composite action が解決されること
- GHCR への push・attestation の push（`gh attestation verify` が通る）
- main の run が失敗したときに Issue ができること（同名の Issue が開いていればコメントになること）
- 公開ジョブで、main の `versions.json` を `git fetch origin main` で読めること
- amd64 のビルド（手元では arm64 だけを確かめた）

## 開発

```sh
npm test                                        # scripts/ の単体テスト（Node 24）
AQUA_CONFIG=.github/aqua-ci/aqua.yaml aqua i     # arbitre / zizmor（CI でだけ使う）
AQUA_CONFIG=.github/aqua.yaml aqua i            # container-structure-test（build.yml が使う）
AQUA_CONFIG=.github/aqua-ci/aqua.yaml aqua exec -- arbitre --profile correctness
AQUA_CONFIG=.github/aqua-ci/aqua.yaml aqua exec -- zizmor --persona pedantic .
```

- アクションは完全な commit SHA で pin する。`.github/workflows/actions.lock` は `gh actions-lock --no-narrow` で作り直す。
  SHA の固定は、Actions の設定 `sha_pinning_required` と CI の actions.lock の verify で守られる
- Renovate は、PR の CI で実行されない action（login・upload/download-artifact・attest・create-github-app-token）を手動マージにしている
  （公開権限を持つか App のトークンを取れる main の run で初めて動くため）
- aqua のツールの版を変えたら、`node scripts/regenerate-aqua-checksums.mjs` で両方の aqua-checksums.json を消して作り直す
  （`aqua update-checksum` は既存のエントリの値を取り直さないため）。
  Renovate の PR では `.github/workflows/update-aqua-checksum.yml` が作り直して、version-bump の App で同じ PR に積む。
  `.github/aqua.yaml` は build.yml が使うツール、`.github/aqua-ci/aqua.yaml` は CI だけで使う（`.github/aqua.yaml` の変更は検査だけの run になり、公開はしない）
- PR とマージキューでは `.github/workflows/ci.yml` が lint・aqua の checksum が作り直した結果と一致するかの検査・テスト・親イメージの pin の検査・
  php と FrankenPHP の amd64 のビルド（push しない。FrankenPHP は同じジョブの php の OCI layout を php-base に使う）・
  Renovate 設定の検証・actions.lock の検証を行い、`CI Gate` に集約する

### GHCR の untagged

再ビルドのたびに、タグの外れた index とアーキごとの manifest が残る。untagged を単純に消すと、タグ付きの index が
参照している子の manifest（アーキごとの manifest や attestation）まで消えてイメージが壊れる。掃除するなら、
index からの参照を検証してから消す仕組みを使う

## ライセンス

このリポジトリのスクリプト・ワークフロー・設定は [MIT License](LICENSE)。公開するイメージに含まれるソフトウェア
（PHP、Debian のパッケージ、FrankenPHP、Caddy など）は、それぞれの上流のライセンスに従う
