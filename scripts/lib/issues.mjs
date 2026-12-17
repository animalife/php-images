const PUSH_TITLE = 'build ワークフローが main で失敗している';
const NIGHT_RE = /^夜のジョブが PHP ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)) を上げられていない$/;

export function issueTitle({ phpVersion }) {
  return phpVersion === '' ? PUSH_TITLE : `夜のジョブが PHP ${phpVersion} を上げられていない`;
}

export function nightIssueVersion(title) {
  return NIGHT_RE.exec(title)?.[1] ?? null;
}

// 成功した run で Issue をどうするか。publish は plan の output（'true' / 'false'、plan が失敗していれば ''）。
// none: 触れない（夜のジョブの run）、close: 閉じる、comment: 閉じずにコメントする、keep: 何もしない。
// 公開しない run は公開のジョブを skip しただけで、Issue の原因が公開の経路の失敗かどうか区別できないので閉じない。
export function successIssueAction({ phpVersion, publish }) {
  if (phpVersion !== '') return 'none';
  if (publish === 'true') return 'close';
  if (publish === 'false') return 'comment';
  if (publish === '') return 'keep';
  throw new Error(`PUBLISH が不正: '${publish}'`);
}
