/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectCatalog, generatePolicy, latestPolicy, prepareCollection } from './audit-extension-marketplace.mjs';

const now = new Date('2026-12-18T10:00:00Z');
const baseline = {
	schemaVersion: 1, policyVersion: '2026.12.21', updatedAt: '2026-12-18T09:00:00Z',
	extensions: [{ id: 'old.blocked', action: 'disable', reason: 'Existing rule' }, { id: 'old.warned', action: 'warn', reason: 'Existing warning' }],
};
const record = (name, description) => ({ namespace: 'test', name, description });

test('generates valid cumulative policies without blocking passive-only tooling', () => {
	const rows = [
		record('agent', 'Autonomous coding agent that edits files.'),
		record('agent', 'Autonomous coding agent that edits files.'),
		record('launcher', 'Run Claude Code in an editor terminal.'),
		record('usage', 'AI coding assistant usage in your VS Code status bar.'),
		record('tracker', 'AI code completion tracker.'),
		record('viewer', 'Browse past Claude Code sessions in a read-only panel.'),
		record('language', 'Syntax highlighting and autocomplete for Python.'),
	];
	const result = generatePolicy(rows, baseline, undefined, now);
	assert.deepEqual(result.automaticallyAdded, ['test.agent', 'test.launcher']);
	assert.equal(result.policy.policyVersion, '2026.12.22');
	assert.equal(result.policy.extensions.length, 4);
	assert.equal(result.policy.extensions.find(rule => rule.id === 'old.warned').action, 'warn');
	const next = generatePolicy([], result.policy, undefined, now);
	assert.deepEqual(next.policy, result.policy);
	assert.deepEqual(latestPolicy(baseline, result.policy), result.policy);
});

test('applies explicit decisions and rejects conflicts, invalid IDs and oversized policies', () => {
	const rows = [record('agent', 'AI coding agent')];
	const overrides = { allow: ['OLD.BLOCKED', 'test.agent'], disable: [{ id: 'manual.blocked', reason: 'Confirmed coding assistant' }] };
	const result = generatePolicy(rows, baseline, overrides, now);
	assert.deepEqual(result.removed, ['old.blocked']);
	assert.deepEqual(result.automaticallyAdded, []);
	assert.deepEqual(result.policy.extensions.map(rule => rule.id), ['manual.blocked', 'old.warned']);
	assert.throws(() => generatePolicy(rows, baseline, { allow: ['test.agent'], disable: [{ id: 'test.agent', reason: 'Conflict' }] }), /Conflicting/);
	assert.throws(() => generatePolicy(rows, baseline, { allow: ['bad_id.name'], disable: [] }), /Invalid/);
	assert.throws(() => generatePolicy(rows, baseline, { allow: [], disable: [{ id: 'manual.blocked', reason: 'x'.repeat(256 * 1024) }] }), /256 KiB/);
	assert.throws(() => latestPolicy(baseline, { ...baseline, extensions: [] }), /same version/);
});

test('starts a new cycle only after completion, and resumes interrupted fresh collections', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'stoneage-collection-'));
	const path = join(directory, 'catalog.json');
	try {
		const rows = Array.from({ length: 120 }, (_, i) => record(`item-${i}`, 'Test fixture'));
		const getPage = async url => {
			const offset = Number(url.searchParams.get('offset'));
			return { offset, totalSize: rows.length, extensions: rows.slice(offset, offset + 100) };
		};
		assert.equal(await prepareCollection(path, true), undefined);
		await collectCatalog(getPage, undefined, path);
		const original = await readFile(path, 'utf8');
		assert.equal((await prepareCollection(path, false)).complete, true);
		assert.equal(await prepareCollection(path, true), undefined);
		assert.equal(await readFile(`${path}.previous`, 'utf8'), original);
		await assert.rejects(collectCatalog(async url => {
			if (Number(url.searchParams.get('offset')) !== 0) {
				throw new Error('Simulated interruption');
			}
			return getPage(url);
		}, undefined, path), /Simulated interruption/);
		assert.equal((await prepareCollection(path, true)).nextOffset, 90);
		await collectCatalog(getPage, undefined, path);
		assert.equal((await prepareCollection(path, false)).records.length, 120);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
