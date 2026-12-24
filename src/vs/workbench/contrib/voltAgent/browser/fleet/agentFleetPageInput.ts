/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { Schemas } from '../../../../../base/common/network.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IEditorSerializer, IUntypedEditorInput } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';

export const OPEN_FLEET_COMMAND_ID = 'volt.fleet.open';
export const AGENT_FLEET_PAGE_EDITOR_ID = 'workbench.editor.voltFleetPage';
const AGENT_FLEET_PAGE_INPUT_ID = 'workbench.input.voltFleetPage';

/**
 * The Fleet page: what waits on the user and what every chat is doing. A page of the agent window,
 * like Usage and Pull Requests. Kept apart from the page itself so layout code can recognise it
 * without importing the page.
 */
export class AgentFleetPageInput extends EditorInput {

	static readonly TypeID = AGENT_FLEET_PAGE_INPUT_ID;
	static readonly EditorID = AGENT_FLEET_PAGE_EDITOR_ID;

	readonly resource = URI.from({ scheme: Schemas.voltFleet, path: 'fleet' });

	override get typeId(): string {
		return AgentFleetPageInput.TypeID;
	}

	override get editorId(): string | undefined {
		return AgentFleetPageInput.EditorID;
	}

	override getName(): string {
		return localize('voltFleet.tab', "Fleet");
	}

	override getIcon(): ThemeIcon {
		return Codicon.inbox;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || other instanceof AgentFleetPageInput;
	}
}

export class AgentFleetPageInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return true;
	}
	serialize(): string {
		return '{}';
	}
	deserialize(instantiationService: IInstantiationService): EditorInput {
		return instantiationService.createInstance(AgentFleetPageInput);
	}
}
