/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { OptimisticEntityStore, OptimisticReducer } from '../../../services/voltRuntime/common/optimistic/optimisticEntityStore.js';
import { IOrchPrompt, IOrchQueueItem } from '../../../services/voltRuntime/common/orchestration/orchestrator.js';

/** A chat's queue as the optimistic layer keeps it: one entity per chat, the whole queue its value. */
export type AgentQueueStore = OptimisticEntityStore<string, readonly IOrchQueueItem[]>;

/**
 * Queue changes this window made whose orchestrator call has not answered yet. Against the agent
 * server every change is a round trip, seconds while the server is busy with agents, so the queue
 * card shows each change at once from here. A change lasts until its call settles (the function
 * each method returns): by then the orchestrator's queue has it, since the server publishes its
 * state before it answers, or it refused it.
 *
 * The changes are pending ops of one entity in an {@link OptimisticEntityStore} (the chat's queue):
 * the queue shown is the orchestrator's with the ops applied in the order they were made, and a
 * change that settles or fails takes its own op away and nothing else. Given the window's store
 * (IVoltOptimisticService.store) and the chat's id, every view of the chat shows the same changes.
 */
export class AgentQueueOverlay {

	private nextToken = 1;

	constructor(
		private readonly store: AgentQueueStore = new OptimisticEntityStore<string, readonly IOrchQueueItem[]>('agentQueue'),
		private readonly key = 'queue',
	) { }

	get isEmpty(): boolean {
		return !this.store.hasPending(this.key);
	}

	/** A prompt on its way into the queue: at the end, or first (`head`, as Send now puts it). */
	add(item: IOrchQueueItem, head = false): () => void {
		// Each Send now goes ahead of the ones before it, as the orchestrator puts it at the head.
		return this.change(queue => queue.some(queued => queued.id === item.id) ? queue : head ? [item, ...queue] : [...queue, item]);
	}

	remove(id: string): () => void {
		return this.change(queue => queue.some(item => item.id === id) ? queue.filter(item => item.id !== id) : queue);
	}

	edit(id: string, prompt: IOrchPrompt): () => void {
		return this.change(queue => queue.some(item => item.id === id) ? queue.map(item => item.id === id ? { ...item, prompt } : item) : queue);
	}

	/** The queue in this order; ids it leaves out keep theirs, after it. */
	reorder(ids: readonly string[]): () => void {
		const rank = new Map(ids.map((id, index) => [id, index]));
		return this.change(queue => {
			const ranked = queue.filter(item => rank.has(item.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
			return ranked.length ? [...ranked, ...queue.filter(item => !rank.has(item.id))] : queue;
		});
	}

	/** The queue as this window shows it: the orchestrator's, with the changes still on their way. */
	apply(queue: readonly IOrchQueueItem[]): readonly IOrchQueueItem[] {
		return this.store.project(this.key, queue) ?? queue;
	}

	private change(reduce: (queue: readonly IOrchQueueItem[]) => readonly IOrchQueueItem[]): () => void {
		const opId = `${this.key}#${this.nextToken++}#${Math.random().toString(36).slice(2)}`;
		const op: OptimisticReducer<readonly IOrchQueueItem[]> = queue => reduce(queue ?? []);
		this.store.apply(this.key, opId, op);
		return () => {
			this.store.ack(opId);
		};
	}
}
