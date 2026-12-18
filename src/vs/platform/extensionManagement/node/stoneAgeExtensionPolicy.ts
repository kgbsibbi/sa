/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceTimeout } from '../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { URI } from '../../../base/common/uri.js';
import { joinPath } from '../../../base/common/resources.js';
import { IFileService } from '../../files/common/files.js';
import { ILogService } from '../../log/common/log.js';
import { IRequestService, readBoundedResponse } from '../../request/common/request.js';
import { EXTENSION_IDENTIFIER_REGEX } from '../common/extensionManagement.js';

interface ExtensionRule {
	readonly action: 'disable' | 'warn';
	readonly reason: string;
}

interface ExtensionPolicy {
	readonly version: readonly number[];
	readonly updatedAt: string;
	readonly rules: ReadonlyMap<string, ExtensionRule>;
}

function parsePolicy(content: string): ExtensionPolicy {
	const data = JSON.parse(content);
	if (data?.schemaVersion !== 1 || typeof data.policyVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.policyVersion)
		|| typeof data.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(data.updatedAt)
		|| !Number.isFinite(Date.parse(data.updatedAt)) || !Array.isArray(data.extensions)) {
		throw new Error('Invalid extension policy schema');
	}

	const version: number[] = data.policyVersion.split('.').map(Number);
	if (!version.every(Number.isSafeInteger)) {
		throw new Error('Invalid extension policy version');
	}

	const rules = new Map<string, ExtensionRule>();
	for (const entry of data.extensions) {
		if (typeof entry?.id !== 'string' || !EXTENSION_IDENTIFIER_REGEX.test(entry.id)
			|| (entry.action !== 'disable' && entry.action !== 'warn') || typeof entry.reason !== 'string' || !entry.reason.trim()) {
			throw new Error('Invalid extension policy rule');
		}
		const id = entry.id.toLowerCase();
		if (rules.has(id)) {
			throw new Error('Duplicate extension policy rule');
		}
		rules.set(id, { action: entry.action, reason: entry.reason });
	}

	return { version, updatedAt: data.updatedAt, rules };
}

function getBlockedExtensions(policy: ExtensionPolicy): Record<string, string> {
	const blocked: Record<string, string> = Object.create(null);
	for (const [id, rule] of policy.rules) {
		if (rule.action === 'disable') {
			blocked[id] = rule.reason;
		}
	}
	return blocked;
}

async function downloadPolicy(requestService: IRequestService, url: string, token: CancellationToken): Promise<ExtensionPolicy> {
	const response = await requestService.request({
		type: 'GET',
		url,
		headers: { Accept: 'application/json' },
		followRedirects: 0,
		disableCache: true,
		callSite: 'stoneAge.extensionPolicy',
	}, token);
	if (response.res.statusCode !== 200) {
		response.stream.destroy();
		throw new Error(`Extension policy server returned HTTP ${response.res.statusCode}`);
	}
	return parsePolicy(await readBoundedResponse(response, 256 * 1024, () => new Error('Extension policy response is too large')));
}

export async function loadStoneAgeExtensionPolicy(
	appRoot: string,
	endpoint: string,
	isBuilt: boolean,
	fileService: IFileService,
	requestService: IRequestService,
	logService: ILogService,
): Promise<Readonly<Record<string, string>>> {
	const resource = joinPath(URI.file(appRoot), 'docs/policy/v1/extensions.json');
	const bundled = parsePolicy((await fileService.readFile(resource)).value.toString());
	const cancellation = new CancellationTokenSource();
	try {
		const url = new URL((!isBuilt && process.env['STONEAGE_EXTENSION_POLICY_URL']) || endpoint);
		const isDevelopmentLoopback = !isBuilt && url.protocol === 'http:' && url.hostname === '127.0.0.1';
		if ((url.protocol !== 'https:' && !isDevelopmentLoopback) || url.username || url.password) {
			throw new Error('Invalid extension policy URL');
		}
		const policy = await raceTimeout(downloadPolicy(requestService, url.href, cancellation.token), 2000, () => cancellation.cancel());
		if (!policy) {
			throw new Error('Extension policy request timed out');
		}
		const difference = policy.version.map((part, index) => part - bundled.version[index]).find(part => part !== 0) ?? 0;
		if (difference < 0) {
			throw new Error('Remote extension policy is older than the bundled policy');
		}
		if (difference === 0 && (policy.updatedAt !== bundled.updatedAt || policy.rules.size !== bundled.rules.size
			|| [...bundled.rules].some(([id, rule]) => policy.rules.get(id)?.action !== rule.action || policy.rules.get(id)?.reason !== rule.reason))) {
			throw new Error('Remote extension policy reuses the bundled version with different content');
		}
		logService.info(`[StoneAge] Using remote extension policy ${policy.version.join('.')}`);
		return getBlockedExtensions(policy);
	} catch (error) {
		logService.warn(`[StoneAge] Using bundled extension policy ${bundled.version.join('.')}`, error);
		return getBlockedExtensions(bundled);
	} finally {
		cancellation.dispose();
	}
}
