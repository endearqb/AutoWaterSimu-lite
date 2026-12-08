import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index';

const indexUrl = 'https://endearqb.github.io/AutoWaterSimu-lite/index.json';
const contents = readFileSync(new URL('../docs/plugin-index.json', import.meta.url), 'utf8');
const index = parseMarketIndex(JSON.parse(contents), indexUrl);
assert.ok(index.plugins.some(plugin => plugin.name === 'dsh-autowatersimu-lite'), 'The index must list AutoWaterSimu Lite');

for (const plugin of index.plugins) {
  for (const { version, source, engines } of plugin.versions) {
    const tag = `refs/tags/v${version}`;
    const commit = execFileSync('git', ['rev-parse', '--verify', `${tag}^{commit}`], { encoding: 'utf8' }).trim();
    const manifest = JSON.parse(execFileSync('git', ['show', `${commit}:package.json`], { encoding: 'utf8' }));
    assert.equal(source.type, 'git');
    assert.equal(source.url, 'https://github.com/endearqb/AutoWaterSimu-lite');
    assert.equal(source.commit, commit, tag);
    assert.equal(plugin.name, manifest.name);
    assert.equal(version, manifest.version);
    assert.equal(engines.dsh, manifest.engines.dsh);
    assert.ok(manifest.dsh?.bundle, `${tag} must contain an installable DSH bundle`);
  }
}
