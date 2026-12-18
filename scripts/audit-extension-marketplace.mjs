/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const registryUrl = 'https://open-vsx.org';
const pageSize = 100;
const pageOverlap = 10;
const defaultCheckpoint = fileURLToPath(new URL('../.build/stoneage-marketplace-catalog.json', import.meta.url));
const bundledPolicyPath = fileURLToPath(new URL('../docs/policy/v1/extensions.json', import.meta.url));
const generatedPolicyPath = fileURLToPath(new URL('../docs/policy/generated/v1/extensions.json', import.meta.url));
const generatedAuditPath = fileURLToPath(new URL('../.build/stoneage-marketplace-audit.json', import.meta.url));
const overridesPath = fileURLToPath(new URL('../docs/policy/marketplace-overrides.json', import.meta.url));
const policySizeLimit = 256 * 1024;
const identifier = /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*$/;
const rules = [
	['AI 코딩 에이전트', /\b(?:AI|LLM|AI-powered|autonomous)\s+(?:coding|code|programming|software development)\s+(?:assistant|agent|copilot)\b/i],
	['AI 코드·테스트·SQL 생성', /\b(?:generat\w+|writ\w+|draft\w+)\s+(?:[\w-]+\s+){0,3}(?:code|queries|SQL|unit tests|test cases)\b|\bcode generation\b/i],
	['AI 자동완성', /\b(?:inline completions?|ghost[- ]text|fill[- ]in[- ]the[- ]middle|code completions?|auto[- ]?complet\w+)\b/i],
	['AI 코드 설명·리뷰·수정', /\b(?:code reviews?|review\w* (?:code|diffs|changes)|explain\w* (?:your |selected )?code|(?:edit|patch|fix)\w* (?:your |source |workspace )?(?:code|files|bugs|diagnostics)|auto[- ]fix\w*)\b/i],
	['AI 채팅·코딩 지원', /\b(?:(?:AI|LLM|ChatGPT|Claude|Ollama|Gemini|DeepSeek|GPT)\s+(?:chat|pair programmer|programmer|copilot|code editor)|(?:AI|LLM)[- ]powered\s+(?:chat|debugg\w+|refactor\w+|test generation)|(?:AI|LLM)[- ](?:assisted|driven)\s+(?:coding|programming|code|debugging)|chat with (?:your codebase|AI|LLMs?|ChatGPT|Claude|Ollama|Gemini|DeepSeek|GPT))\b/i],
];
const model = /\b(?:AI|LLMs?|GPT[\w.-]*|ChatGPT|Copilot|Claude|OpenAI|Codex|Gemini|DeepSeek|Ollama|LM Studio|OpenRouter|Qwen|Mistral|language models?)\b/i;
const codingTool = /\b(?:Claude Code|Codex(?: CLI)?|Gemini CLI|OpenCode|Qwen Code|Aider|ACP(?:-compatible)?|Agent Client Protocol)\b/i;
const sessionAction = /\b(?:resum\w*|relaunch\w*|launch\w*|start\w*|spawn\w*|executes?|run(?:s|ning)?|reconnect\w*|one[- ]click (?:open|connect)|connect\w* to)\b/i;

// Automatic blocking requires an explicit statement of a capability, not just a mention of AI.
const automaticRules = [
	['AI 코딩 에이전트·어시스턴트', /^(?:(?:an?|the|your|free|private|local(?:-first)?|offline|open[- ]source|autonomous|agentic|intelligent|advanced|powerful|multi-agent|bring-your-own-key)\s+)*(?:AI(?:[- ]powered)?|LLM(?:[- ]powered)?|agentic|autonomous)\s+(?:coding|code|programming|software development)\s+(?:assistant|agent|copilot)\b/i],
	['AI 자동완성', /^(?:(?:an?|free|fast|lightweight|private|local|offline|open[- ]source)\s+)*(?:AI(?:[- ]powered)?|LLM(?:[- ]powered)?)\s+(?:inline (?:code )?completions?|code completions?|(?:code )?auto[- ]?complet\w+)\b/i],
	['AI 채팅·코드 리뷰·디버깅', /^(?:(?:an?|free|private|local(?:-first)?|offline|open[- ]source)\s+)*(?:AI|LLM)[- ]powered\s+(?:debugging assistant|refactoring|code review with (?:inline|automatic)|chat assistant)\b/i],
	['외부 AI 코딩 도구 실행·연결', /^(?:launch|run|start|resume|relaunch|chat with)\s+(?:(?:your|local|the|official)\s+)*(?:Claude Code|Codex\b|Gemini CLI|OpenCode\b|Qwen Code|Aider\b|Grok Build|GitHub Copilot CLI)\b/i],
	['AI 모델과 직접 대화', /^chat with\s+(?:(?:your|local|the|official)\s+)*(?:ChatGPT|Claude|Gemini|DeepSeek|Ollama|GPT[\w.-]*|LLMs?|OpenAI)\b/i],
	['AI 코드 생성·수정', /^(?:generate|write|fix|refactor|explain)\s+(?:(?:your|selected|source|the)\s+)?(?:code|unit tests|SQL)\s+(?:with|using|via|from)\s+(?:AI|LLMs?|natural language|a prompt|ChatGPT|Claude|OpenAI|Gemini|Ollama)\b/i],
];

function automaticReason(description) {
	// Negated capabilities and tooling that merely reports on other assistants need manual review.
	if (/\b(?:no AI|without AI|not an AI|read-only|viewer only|monitor(?:ing)? only|usage (?:tracker|meter)|syntax highlighting only|(?:assistant|agent|copilot|completions?|autocomplete|code reviews?)\s+(?:usage|statistics|monitoring|status|activity|history|analytics|tracker|dashboard|viewer|logs?))\b/i.test(description)) {
		return undefined;
	}
	const match = automaticRules.find(([, pattern]) => pattern.test(description.trim()));
	return match ? `${match[0]} 기능을 제공하는 확장 (Open VSX 설명 기준)` : undefined;
}

async function requestPage(url) {
	for (let attempt = 1; ; attempt++) {
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { Accept: 'application/json' } });
		if (response.ok) {
			return response.json();
		}
		await response.body?.cancel();
		if (attempt === 3 || (response.status !== 429 && response.status < 500)) {
			throw new Error(`Open VSX returned HTTP ${response.status} for offset ${url.searchParams.get('offset')}`);
		}
		const retryAfter = response.headers.get('retry-after');
		const wait = retryAfter && /^\d+$/.test(retryAfter)
			? Number(retryAfter) * 1000
			: retryAfter ? Date.parse(retryAfter) - Date.now() : attempt * 1000;
		if (wait > 60_000) {
			throw new Error(`Open VSX asked to retry after ${retryAfter}; run the audit again after that time`);
		}
		await delay(Number.isFinite(wait) ? Math.max(1000, wait) : attempt * 1000);
	}
}

async function readCheckpoint(path) {
	if (!path) {
		return undefined;
	}
	let contents;
	try {
		contents = await readFile(path, 'utf8');
	} catch (error) {
		if (error.code === 'ENOENT') {
			return undefined;
		}
		throw error;
	}
	const state = JSON.parse(contents);
	if (state.schemaVersion !== 1 || state.registry !== registryUrl || !Array.isArray(state.records)
		|| !Number.isSafeInteger(state.nextOffset) || state.nextOffset < 0
		|| !Number.isSafeInteger(state.totalSize) || state.totalSize <= 0
		|| !Number.isSafeInteger(state.totalChanges) || state.totalChanges < 0
		|| (state.invalidRecords !== undefined && !Array.isArray(state.invalidRecords))
		|| typeof state.complete !== 'boolean') {
		throw new Error(`Invalid catalog checkpoint: ${path}`);
	}
	state.invalidRecords ??= [];
	return state;
}

async function saveCheckpoint(path, state, indent) {
	if (!path) {
		return;
	}
	await mkdir(dirname(path), { recursive: true });
	const temporaryPath = `${path}.${process.pid}.tmp`;
	try {
		await writeFile(temporaryPath, JSON.stringify(state, null, indent) + (indent ? '\n' : ''), 'utf8');
		await rename(temporaryPath, path);
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

function normalizeRecord(record) {
	if (typeof record?.namespace !== 'string' || typeof record?.name !== 'string'
		|| !identifier.test(`${record.namespace}.${record.name}`.toLowerCase())) {
		return undefined;
	}
	return {
		namespace: record.namespace,
		name: record.name,
		displayName: typeof record.displayName === 'string' ? record.displayName : null,
		description: typeof record.description === 'string' ? record.description : null,
		version: record.version ?? null,
		targetPlatform: record.targetPlatform ?? null,
		preRelease: record.preRelease ?? null,
	};
}

function recordKey(record) {
	return JSON.stringify([`${record.namespace}.${record.name}`.toLowerCase(), record.version, record.targetPlatform, record.preRelease]);
}

function invalidRecordKey(record) {
	return JSON.stringify(record);
}

export async function collectCatalog(getPage = requestPage, progress = () => {}, checkpointPath) {
	const saved = await readCheckpoint(checkpointPath);
	if (saved?.complete) {
		progress(saved.nextOffset, saved.totalSize, saved);
		return saved.records;
	}
	const state = saved ?? { schemaVersion: 1, registry: registryUrl, nextOffset: 0, totalSize: 0, totalChanges: 0, complete: false, records: [], invalidRecords: [] };
	const recordsByKey = new Map(state.records.map(record => [recordKey(record), record]));
	const invalidRecordsByKey = new Map(state.invalidRecords.map(entry => [invalidRecordKey(entry.record), entry]));
	let emptyAttempts = 0;

	while (!state.complete) {
		const offset = state.nextOffset;
		const url = new URL('/api/-/query', registryUrl);
		url.search = new URLSearchParams({ size: String(pageSize), offset: String(offset), includeAllVersions: 'false' });
		const page = await getPage(url);
		if (!Array.isArray(page?.extensions) || !Number.isSafeInteger(page.totalSize) || page.totalSize <= 0 || page.offset !== offset) {
			throw new Error(`Invalid or empty Open VSX catalog response at offset ${offset}`);
		}
		if (page.extensions.length === 0 && offset < page.totalSize) {
			if (++emptyAttempts < 3) {
				await delay(1000);
				continue;
			}
			throw new Error(`Open VSX returned an empty page before the reported end at offset ${offset}. Run again to resume.`);
		}
		emptyAttempts = 0;
		const previousSize = recordsByKey.size;
		const previousInvalidSize = invalidRecordsByKey.size;
		for (const [index, record] of page.extensions.entries()) {
			const normalized = normalizeRecord(record);
			if (!normalized) {
				const key = invalidRecordKey(record);
				if (!invalidRecordsByKey.has(key)) {
					invalidRecordsByKey.set(key, { offset: offset + index, record });
				}
				continue;
			}
			recordsByKey.set(recordKey(normalized), normalized);
		}
		const end = offset + page.extensions.length;
		const complete = end >= page.totalSize;
		if (!complete && recordsByKey.size === previousSize && invalidRecordsByKey.size === previousInvalidSize) {
			throw new Error(`Open VSX returned a fully repeated page at offset ${offset}. Run again to resume.`);
		}
		if (state.totalSize && state.totalSize !== page.totalSize) {
			state.totalChanges++;
		}
		state.totalSize = page.totalSize;
		state.complete = complete;
		// Overlap adjacent pages to reduce gaps from additions or removals during collection.
		state.nextOffset = complete ? end : end - Math.min(pageOverlap, Math.floor(page.extensions.length / 2));
		state.records = [...recordsByKey.values()];
		state.invalidRecords = [...invalidRecordsByKey.values()];
		await saveCheckpoint(checkpointPath, state);
		progress(state.nextOffset, state.totalSize, state);
	}
	return state.records;
}

export function auditCatalog(records, policy) {
	const blocked = new Set(policy.extensions.filter(rule => rule.action === 'disable').map(rule => rule.id.toLowerCase()));
	const catalogIds = new Set();
	const describedIds = new Set();
	const candidates = new Map();

	for (const record of records) {
		const id = `${record.namespace}.${record.name}`.toLowerCase();
		catalogIds.add(id);
		const description = record.description?.trim() ?? '';
		if (description) {
			describedIds.add(id);
		}
		if (!description || blocked.has(id)) {
			continue;
		}
		const text = `${record.displayName ?? ''} ${description}`;
		const matches = model.test(text) ? rules.filter(([, pattern]) => pattern.test(text)).map(([reason]) => reason) : [];
		if (codingTool.test(text) && sessionAction.test(description)) {
			matches.push('외부 AI 코딩 세션 실행·연결·재개');
		}
		if (automaticReason(description) && !matches.length) {
			matches.push('명시적인 AI 코딩 기능');
		}
		if (!matches.length) {
			continue;
		}
		const candidate = candidates.get(id) ?? { id, url: `${registryUrl}/extension/${record.namespace}/${record.name}`, evidence: [] };
		if (!candidate.evidence.some(entry => entry.description === description)) {
			candidate.evidence.push({ displayName: record.displayName ?? record.name, description, matches });
		}
		candidates.set(id, candidate);
	}

	return {
		registry: registryUrl,
		policyVersion: policy.policyVersion,
		catalogRecords: records.length,
		catalogExtensions: catalogIds.size,
		extensionsWithoutDescription: catalogIds.size - describedIds.size,
		alreadyBlocked: [...catalogIds].filter(id => blocked.has(id)).length,
		candidates: [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id)),
	};
}

async function readOptionalJson(path) {
	try {
		return JSON.parse(await readFile(path, 'utf8'));
	} catch (error) {
		if (error.code !== 'ENOENT') {
			throw error;
		}
		return undefined;
	}
}

function validateRule(rule) {
	if (typeof rule?.id !== 'string' || !identifier.test(rule.id.toLowerCase())
		|| !['disable', 'warn'].includes(rule.action) || typeof rule.reason !== 'string' || !rule.reason.trim()) {
		throw new Error(`Invalid extension policy rule: ${rule?.id}`);
	}
	return { id: rule.id.toLowerCase(), action: rule.action, reason: rule.reason };
}

function validatePolicy(policy) {
	if (policy?.schemaVersion !== 1 || typeof policy.policyVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(policy.policyVersion)
		|| !policy.policyVersion.split('.').map(Number).every(Number.isSafeInteger)
		|| typeof policy.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(policy.updatedAt)
		|| !Number.isFinite(Date.parse(policy.updatedAt)) || !Array.isArray(policy.extensions)) {
		throw new Error('Invalid extension policy schema');
	}
	const extensions = policy.extensions.map(validateRule).sort((a, b) => a.id.localeCompare(b.id));
	if (new Set(extensions.map(rule => rule.id)).size !== extensions.length) {
		throw new Error('Duplicate extension policy rule');
	}
	return { schemaVersion: 1, policyVersion: policy.policyVersion, updatedAt: policy.updatedAt, extensions };
}

function compareVersions(a, b) {
	const right = b.split('.').map(Number);
	return a.split('.').map((part, index) => Number(part) - right[index]).find(value => value !== 0) ?? 0;
}

export function latestPolicy(bundled, generated) {
	const base = validatePolicy(bundled);
	if (!generated) {
		return base;
	}
	const previous = validatePolicy(generated);
	const difference = compareVersions(previous.policyVersion, base.policyVersion);
	if (difference === 0 && JSON.stringify(previous) !== JSON.stringify(base)) {
		throw new Error('Bundled and generated policies have the same version but different content. Increase the version of the intended baseline.');
	}
	return difference > 0 ? previous : base;
}

export function generatePolicy(records, baseline, overrides = { allow: [], disable: [] }, now = new Date()) {
	const previous = validatePolicy(baseline);
	if (!Array.isArray(overrides?.allow) || !Array.isArray(overrides.disable)) {
		throw new Error('Invalid marketplace overrides: expected allow and disable arrays');
	}
	const allowed = new Set();
	for (const id of overrides.allow) {
		if (typeof id !== 'string' || !identifier.test(id.toLowerCase()) || allowed.has(id.toLowerCase())) {
			throw new Error(`Invalid or duplicate allow override: ${id}`);
		}
		allowed.add(id.toLowerCase());
	}
	const manual = new Map();
	for (const entry of overrides.disable) {
		const rule = validateRule({ ...entry, action: 'disable' });
		if (allowed.has(rule.id) || manual.has(rule.id)) {
			throw new Error(`Conflicting or duplicate override: ${rule.id}`);
		}
		manual.set(rule.id, rule);
	}
	const extensions = new Map(previous.extensions.map(rule => [rule.id, rule]));
	const removed = [...allowed].filter(id => extensions.delete(id));
	const manuallyAdded = [];
	for (const [id, rule] of manual) {
		if (extensions.get(id)?.action !== 'disable' || extensions.get(id)?.reason !== rule.reason) {
			manuallyAdded.push(id);
		}
		extensions.set(id, rule);
	}
	const automaticallyAdded = [];
	for (const record of records) {
		const id = `${record.namespace}.${record.name}`.toLowerCase();
		if (extensions.has(id) || allowed.has(id)) {
			continue;
		}
		const reason = typeof record.description === 'string' && automaticReason(record.description);
		if (reason) {
			const rule = validateRule({ id, action: 'disable', reason });
			extensions.set(id, rule);
			automaticallyAdded.push(id);
		}
	}
	const nextExtensions = [...extensions.values()].sort((a, b) => a.id.localeCompare(b.id));
	let policy = previous;
	if (JSON.stringify(nextExtensions) !== JSON.stringify(previous.extensions)) {
		const version = previous.policyVersion.split('.').map(Number);
		version[2]++;
		const dateVersion = `${now.getUTCFullYear()}.${now.getUTCMonth() + 1}.${now.getUTCDate()}`;
		const policyVersion = compareVersions(dateVersion, version.join('.')) > 0 ? dateVersion : version.join('.');
		policy = validatePolicy({ schemaVersion: 1, policyVersion, updatedAt: now.toISOString(), extensions: nextExtensions });
	}
	if (Buffer.byteLength(JSON.stringify(policy, null, '\t') + '\n') > policySizeLimit) {
		throw new Error('Generated policy exceeds the SA server response limit (256 KiB). No policy was written.');
	}
	return { policy, automaticallyAdded, manuallyAdded, removed, allowed: [...allowed] };
}

async function exportPolicy(state, baseline) {
	if (!state?.complete) {
		throw new Error('Catalog collection is incomplete. Run with --collect or --update to resume first.');
	}
	const overrides = await readOptionalJson(overridesPath);
	const result = generatePolicy(state.records, baseline, overrides);
	const audit = auditCatalog(state.records, result.policy);
	await saveCheckpoint(generatedAuditPath, {
		...audit,
		previousPolicyVersion: baseline.policyVersion,
		catalogReportedTotal: state.totalSize,
		catalogTotalChanges: state.totalChanges,
		invalidRecords: state.invalidRecords,
		automaticallyAdded: result.automaticallyAdded,
		manuallyAdded: result.manuallyAdded,
		removedByOverride: result.removed,
		allowedByOverride: result.allowed,
		candidates: audit.candidates.filter(candidate => !result.allowed.includes(candidate.id)),
	}, '\t');
	await saveCheckpoint(generatedPolicyPath, result.policy, '\t');
	console.error(`Policy ${result.policy.policyVersion}: ${result.policy.extensions.length} rules, ${result.automaticallyAdded.length} automatically added, ${result.manuallyAdded.length} manual changes, ${result.removed.length} removed`);
	console.error(`Upload: ${generatedPolicyPath}`);
	console.error(`Review: ${generatedAuditPath}`);
}

export async function prepareCollection(path, refresh) {
	const saved = await readCheckpoint(path);
	if (refresh && saved?.complete) {
		// Retain the last completed catalog when starting a new collection cycle.
		await rename(path, `${path}.previous`);
		return undefined;
	}
	return saved;
}

async function main() {
	const args = process.argv.slice(2);
	const mode = args[0];
	if (args.length > 1 || (mode && !['--collect', '--audit', '--update', '--generate'].includes(mode))) {
		throw new Error('Usage: node scripts/audit-extension-marketplace.mjs [--collect | --audit | --update | --generate]');
	}
	const saved = await prepareCollection(defaultCheckpoint, mode === '--update');
	if ((mode === '--audit' || mode === '--generate') && !saved?.complete) {
		throw new Error('Catalog collection is incomplete. Run with --collect to resume first.');
	}
	if (mode === '--update' && !saved) {
		console.error('Starting a new Open VSX catalog collection at offset 0');
	}
	if (mode !== '--audit' && mode !== '--generate') {
		if (saved && !saved.complete) {
			console.error(`Resuming Open VSX at offset ${saved.nextOffset} (${saved.records.length} saved records)`);
		}
		let lastReported = saved?.nextOffset ?? 0;
		await collectCatalog(undefined, (done, total, state) => {
			if (state.complete || done - lastReported >= 1000) {
				console.error(`Open VSX: ${done}/${total}, ${state.records.length} saved records, ${state.invalidRecords.length} invalid-ID records saved for review`);
				lastReported = done;
			}
		}, defaultCheckpoint);
		console.error(`Catalog saved: ${defaultCheckpoint}`);
	}
	if (mode === '--collect') {
		return;
	}
	const state = await readCheckpoint(defaultCheckpoint);
	const policy = latestPolicy(await readOptionalJson(bundledPolicyPath), await readOptionalJson(generatedPolicyPath));
	if (mode === '--update' || mode === '--generate') {
		await exportPolicy(state, policy);
		return;
	}
	console.log(JSON.stringify({
		...auditCatalog(state.records, policy),
		catalogReportedTotal: state.totalSize,
		catalogTotalChanges: state.totalChanges,
		invalidRecords: state.invalidRecords,
	}, null, '\t'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch(error => {
		console.error(error.message);
		process.exitCode = 1;
	});
}
