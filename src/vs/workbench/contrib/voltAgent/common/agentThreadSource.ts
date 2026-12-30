/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * A prompt another chat's agent sent (thread_send), started (thread_launch) or forked into
 * (thread_fork), or a fork's changes merged back into it (thread_merge_back), carried as `host`: the
 * transcript shows it as that chat's message, not the user's. `continue`: the user's own queued
 * message, moved out of that chat into a new one.
 */
export interface IAgentThreadSourceHost {
	readonly fromThread: {
		readonly id: string;
		readonly title: string;
		/** `voice`: a voice call's agent sent it (`id` is the call). */
		readonly kind: 'message' | 'launch' | 'fork' | 'merge' | 'continue' | 'voice';
		/** An agent outside Volt (OAuth MCP): `title` is its name and `id` is no chat. */
		readonly external?: boolean;
	};
}
