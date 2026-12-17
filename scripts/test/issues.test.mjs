import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueTitle, nightIssueVersion, successIssueAction } from '../lib/issues.mjs';

// 夜のジョブの失敗と push・復旧の失敗は Issue を分ける。無関係な push の成功で夜の失敗の記録が消えないように。
test('Issue のタイトルは、push・復旧と夜のジョブ（版ごと）で分ける', () => {
  assert.equal(issueTitle({ phpVersion: '' }), 'build ワークフローが main で失敗している');
  assert.equal(issueTitle({ phpVersion: '8.6.1' }), '夜のジョブが PHP 8.6.1 を上げられていない');
});

test('夜のジョブの Issue のタイトルから版を読む', () => {
  assert.equal(nightIssueVersion('夜のジョブが PHP 8.6.1 を上げられていない'), '8.6.1');
  assert.equal(nightIssueVersion('build ワークフローが main で失敗している'), null);
  assert.equal(nightIssueVersion('夜のジョブが PHP 8.6 を上げられていない'), null);
});

test('成功した run: 夜のジョブの run は Issue に触れない', () => {
  for (const publish of ['true', 'false', '']) {
    assert.equal(successIssueAction({ phpVersion: '8.6.1', publish }), 'none', publish);
  }
});

test('成功した run: 公開した push・復旧の run は Issue を閉じる', () => {
  assert.equal(successIssueAction({ phpVersion: '', publish: 'true' }), 'close');
});

// 公開しない run は公開のジョブを skip して成功するだけなので、Issue の原因が公開の経路の失敗でも閉じてしまわないように。
test('成功した run: 公開しない run は Issue を閉じず、コメントだけ残す', () => {
  assert.equal(successIssueAction({ phpVersion: '', publish: 'false' }), 'comment');
});

// plan の output が空になるのは plan が失敗したときだけで、その run は失敗の経路に入る。ここに来たら閉じない側に倒す。
test('成功した run: 公開するかが分からなければ閉じない', () => {
  assert.equal(successIssueAction({ phpVersion: '', publish: '' }), 'keep');
});

test('成功した run: 公開するかの値が不正なら失敗', () => {
  assert.throws(() => successIssueAction({ phpVersion: '', publish: 'yes' }), /yes/);
});
