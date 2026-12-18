/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IProductConfiguration } from '../../../base/common/product.js';
import { localize } from '../../../nls.js';

export function getStoneAgeExtensionBlockReason(product: IProductConfiguration, extensionId: string): string | undefined {
	const id = extensionId.toLowerCase();
	const reason = product.stoneAgeBlockedExtensions?.[id];
	if (reason !== undefined) {
		return reason;
	}
	if (product.disableBuiltInAI && (id === product.defaultChatAgent?.extensionId.toLowerCase() || id === product.defaultChatAgent?.chatExtensionId.toLowerCase())) {
		return localize('stoneAgeBuiltInAIExtensionBlocked', "Built-in AI extensions are disabled in StoneAge.");
	}
	return undefined;
}
