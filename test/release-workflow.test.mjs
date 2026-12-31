import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const workflow=readFileSync(new URL('../.github/workflows/release.yml',import.meta.url),'utf8');

test('trusted CLI publish job reports the exact verified release commit',()=>{
 assert.ok(workflow.includes("  publish:\n    name: 'Publish CLI ${{ needs.plan.outputs.sha || needs.integrate_release_pr.outputs.sha }}'\n"));
 assert.ok(workflow.includes('          ref: ${{ needs.plan.outputs.sha || needs.integrate_release_pr.outputs.sha }}'));
});

test('trusted CLI publish job retains all package and draft publication gates',()=>{
 assert.ok(workflow.includes('      - name: Verify all four packages and publish the draft'));
 assert.ok(workflow.includes('          for platform in linux-amd64 linux-arm64 darwin-amd64 darwin-arm64; do'));
 assert.ok(workflow.includes('            (cd dist && sha256sum -c "$f.sha256")'));
 assert.ok(workflow.includes('          gh release edit "$TAG" --draft=false --latest'));
});
