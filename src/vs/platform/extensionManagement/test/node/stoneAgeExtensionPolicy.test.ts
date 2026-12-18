/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IRequestOptions } from '../../../../base/parts/request/common/request.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import { IRequestService } from '../../../request/common/request.js';
import { loadStoneAgeExtensionPolicy } from '../../node/stoneAgeExtensionPolicy.js';

suite('StoneAge extension policy', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const root = URI.file('/stoneage');
	const endpoint = 'https://stoneage-policy.example.invalid/v1/extensions.json';
	const bundledRule = { id: 'example.bundled', action: 'disable', reason: 'Bundled rule' };
	const remoteRule = { id: 'Example.Remote', action: 'disable', reason: 'Remote rule' };
	const warnRule = { id: 'example.warn', action: 'warn', reason: 'Review only' };

	function policy(policyVersion: string, extensions: object[]): string {
		return JSON.stringify({ schemaVersion: 1, updatedAt: '2026-12-17T04:29:02Z', policyVersion, extensions });
	}

	async function load(statusCode: number, response: string): Promise<Record<string, string>> {
		const logService = store.add(new NullLogService());
		const fileService = store.add(new FileService(logService));
		store.add(fileService.registerProvider('file', store.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(joinPath(root, 'docs/policy/v1/extensions.json'), VSBuffer.fromString(policy('2026.12.17', [bundledRule])));
		const requestService = new class extends mock<IRequestService>() {
			override async request(options: IRequestOptions) {
				assert.strictEqual(options.url, endpoint);
				assert.strictEqual(options.type, 'GET');
				assert.strictEqual(options.followRedirects, 0);
				return { res: { statusCode, headers: {} }, stream: bufferToStream(VSBuffer.fromString(response)) };
			}
		};
		return { ...await loadStoneAgeExtensionPolicy(root.fsPath, endpoint, true, fileService, requestService, logService) };
	}

	test('accepts a newer remote policy and blocks only disable rules', async () => {
		assert.deepStrictEqual(await load(200, policy('2026.12.18', [remoteRule, warnRule])), { 'example.remote': 'Remote rule' });
	});

	test('falls back for non-200 responses and invalid JSON', async () => {
		assert.deepStrictEqual(await load(404, policy('2026.12.18', [remoteRule])), { 'example.bundled': 'Bundled rule' });
		assert.deepStrictEqual(await load(200, 'broken'), { 'example.bundled': 'Bundled rule' });
	});

	test('falls back for duplicate IDs, an older version or changed content with the bundled version', async () => {
		const expected = { 'example.bundled': 'Bundled rule' };
		assert.deepStrictEqual(await load(200, policy('2026.12.18', [remoteRule, { ...remoteRule, id: 'example.remote' }])), expected);
		assert.deepStrictEqual(await load(200, policy('2026.12.16', [remoteRule])), expected);
		assert.deepStrictEqual(await load(200, policy('2026.12.17', [remoteRule])), expected);
	});
});
