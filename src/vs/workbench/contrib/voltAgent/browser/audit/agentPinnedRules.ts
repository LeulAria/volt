/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { addRules, detectRules, IPinnedRule } from '../../../../services/voltRuntime/common/audit/pinnedRules.js';
import { AGENT_PIN_RULES_SETTING } from '../../common/agentAuditSettings.js';

export const IAgentPinnedRulesService = createDecorator<IAgentPinnedRulesService>('agentPinnedRulesService');

/**
 * The rules pinned on each chat. A rule is a sentence the user wrote, kept as an object: shown
 * above the composer, sent to the agent with its instructions (again after a compaction), and
 * checked against each finished turn. Kept with the profile, so a chat's rules follow it between
 * windows and restarts.
 */
export interface IAgentPinnedRulesService {
	readonly _serviceBrand: undefined;
	/** A chat's rules changed (fires with the chat id). */
	readonly onDidChange: Event<string>;
	rules(chatId: string): readonly IPinnedRule[];
	/** Pins the standing rules a prompt states, when the setting is on. Returns the ones it added. */
	pinFromPrompt(chatId: string, turnId: string, prompt: string): readonly IPinnedRule[];
	/** Pins a rule the user typed. Undefined when it is empty or already pinned. */
	add(chatId: string, text: string): IPinnedRule | undefined;
	remove(chatId: string, ruleId: string): void;
	clear(chatId: string): void;
}

const STORAGE_KEY = 'volt.agent.pinnedRules';
/** Chats whose rules are kept; the ones changed longest ago go first. */
const MAX_CHATS = 300;

interface IStoredChat {
	readonly rules: IPinnedRule[];
	readonly at: number;
}

export class AgentPinnedRulesService extends Disposable implements IAgentPinnedRulesService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange = this._onDidChange.event;

	private readonly chats = new Map<string, IStoredChat>();

	constructor(
		@IStorageService private readonly storage: IStorageService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		this.load();
		// Another window of this profile changed a chat's rules.
		this._register(this.storage.onDidChangeValue(StorageScope.PROFILE, STORAGE_KEY, this._store)(() => {
			const before = new Map(this.chats);
			this.load();
			for (const chatId of new Set([...before.keys(), ...this.chats.keys()])) {
				if (JSON.stringify(before.get(chatId)?.rules ?? []) !== JSON.stringify(this.chats.get(chatId)?.rules ?? [])) {
					this._onDidChange.fire(chatId);
				}
			}
		}));
	}

	rules(chatId: string): readonly IPinnedRule[] {
		return this.chats.get(chatId)?.rules ?? [];
	}

	pinFromPrompt(chatId: string, turnId: string, prompt: string): readonly IPinnedRule[] {
		if (this.configurationService.getValue<boolean>(AGENT_PIN_RULES_SETTING) === false) {
			return [];
		}
		const found = detectRules(prompt);
		if (!found.length) {
			return [];
		}
		const { rules, added } = addRules(this.rules(chatId), found, { at: Date.now(), turnId, source: 'detected', id: () => generateUuid() });
		if (added.length) {
			this.set(chatId, rules);
		}
		return added;
	}

	add(chatId: string, text: string): IPinnedRule | undefined {
		const { rules, added } = addRules(this.rules(chatId), [text.trim()], { at: Date.now(), source: 'user', id: () => generateUuid() });
		if (!added.length) {
			return undefined;
		}
		this.set(chatId, rules);
		return added[0];
	}

	remove(chatId: string, ruleId: string): void {
		const rules = this.rules(chatId);
		const next = rules.filter(rule => rule.id !== ruleId);
		if (next.length !== rules.length) {
			this.set(chatId, next);
		}
	}

	clear(chatId: string): void {
		if (this.rules(chatId).length) {
			this.set(chatId, []);
		}
	}

	private set(chatId: string, rules: readonly IPinnedRule[]): void {
		if (rules.length) {
			this.chats.set(chatId, { rules: [...rules], at: Date.now() });
		} else {
			this.chats.delete(chatId);
		}
		this.save();
		this._onDidChange.fire(chatId);
	}

	private load(): void {
		this.chats.clear();
		const raw = this.storage.get(STORAGE_KEY, StorageScope.PROFILE);
		if (!raw) {
			return;
		}
		try {
			const parsed = JSON.parse(raw) as Record<string, { rules?: unknown; at?: unknown }>;
			for (const [chatId, entry] of Object.entries(parsed)) {
				const rules = (Array.isArray(entry?.rules) ? entry.rules : []).filter((rule): rule is IPinnedRule =>
					!!rule && typeof rule === 'object' && typeof (rule as IPinnedRule).id === 'string' && typeof (rule as IPinnedRule).text === 'string' && !!(rule as IPinnedRule).text.trim());
				if (rules.length) {
					this.chats.set(chatId, { rules, at: typeof entry.at === 'number' ? entry.at : 0 });
				}
			}
		} catch {
			// Unreadable: start without rules; the next change writes a clean value.
		}
	}

	private save(): void {
		const kept = [...this.chats].sort((a, b) => b[1].at - a[1].at).slice(0, MAX_CHATS);
		if (!kept.length) {
			this.storage.remove(STORAGE_KEY, StorageScope.PROFILE);
			return;
		}
		this.storage.store(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)), StorageScope.PROFILE, StorageTarget.MACHINE);
	}
}

registerSingleton(IAgentPinnedRulesService, AgentPinnedRulesService, InstantiationType.Delayed);
