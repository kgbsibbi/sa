/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { AbstractPolicyService } from '../../policy/common/policy.js';
import { StoneAgeDisableBuiltInAIPolicyName } from './chatSettings.js';

export class StoneAgeChatPolicyService extends AbstractPolicyService {
	constructor() {
		super();
		this.policyDefinitions[StoneAgeDisableBuiltInAIPolicyName] = { type: 'boolean' };
		this.updatePolicyValue(StoneAgeDisableBuiltInAIPolicyName, true);
	}

	protected async _updatePolicyDefinitions(): Promise<void> {
		// The product policy value is fixed for the lifetime of the application.
	}
}
