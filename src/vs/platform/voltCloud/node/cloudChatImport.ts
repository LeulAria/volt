/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The local half of bringing a machine's chats home: an archive made by chatTarScript is checked,
// unpacked into a private folder, and its chats are copied into this computer's chat history.

import { constants, promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../base/common/path.js';
import { checkChatTarEntries, ICloudChatIndex, mayReplaceLocalChat, mergeFetchedChats, parseChatIndex, parseTarListing } from '../common/cloudChats.js';
import { runProcess, toolPath } from './awsCli.js';
import { writeFileAtomic } from './cloudSecrets.js';

export interface ICloudChatImport {
	/** The .tar.gz streamed from the machine. */
	readonly archive: string;
	/** This computer's `agentSessions` folder. */
	readonly historyRoot: string;
	/** The chats asked for; anything else in the archive refuses it. */
	readonly ids: readonly string[];
	/** The machine's index, for titles and the rest of each chat's entry. */
	readonly remoteIndex: ICloudChatIndex | undefined;
	readonly machine: { readonly id: string; readonly label: string };
}

export interface ICloudChatImportResult {
	readonly chatIds: readonly string[];
	readonly failed: readonly { readonly id: string; readonly error: string }[];
}

async function tar(args: readonly string[]): Promise<string> {
	const result = await runProcess('tar', args, { timeoutMs: 5 * 60_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, PATH: toolPath(), LC_ALL: 'C' } });
	if (result.code !== 0) {
		throw new Error(`The copy from the machine could not be read: ${result.stderr.trim().split('\n').pop() || 'tar failed'}`);
	}
	return result.stdout;
}

async function exists(path: string): Promise<boolean> {
	return fs.lstat(path).then(() => true, () => false);
}

/** Copies one unpacked file into place through a temporary name, so a reader never sees half of it. */
async function place(from: string, to: string): Promise<void> {
	const temp = `${to}.${process.pid}.import.tmp`;
	try {
		await fs.copyFile(from, temp, constants.COPYFILE_EXCL);
		await fs.rename(temp, to);
	} catch (error) {
		await fs.rm(temp, { force: true });
		throw error;
	}
}

export async function importChatArchive(options: ICloudChatImport): Promise<ICloudChatImportResult> {
	const { archive, historyRoot, ids, machine } = options;
	const check = checkChatTarEntries(parseTarListing(await tar(['-tzf', archive]), await tar(['-tvzf', archive])), ids);
	const failed: { id: string; error: string }[] = [];
	const sessionsDir = join(historyRoot, 'sessions');
	const attachmentsDir = join(historyRoot, 'attachments');
	const indexFile = join(historyRoot, 'index.json');

	const stage = await fs.mkdtemp(join(tmpdir(), 'volt-cloud-chats-'));
	try {
		await fs.chmod(stage, 0o700);
		// bsdtar and GNU tar both refuse to write through a link or above the folder; the entries were checked above as well.
		await tar(['-xzf', archive, '-C', stage, '--no-same-owner', '--no-same-permissions']);
		const plain = async (relative: string) => {
			const stat = await fs.lstat(join(stage, relative)).catch(() => undefined);
			return !!stat && stat.isFile() && stat.nlink === 1;
		};

		await fs.mkdir(sessionsDir, { recursive: true });
		await fs.mkdir(attachmentsDir, { recursive: true });
		let localText: string | undefined;
		try {
			localText = await fs.readFile(indexFile, 'utf8');
		} catch {
			// no index yet
		}
		const localIndex = localText === undefined ? undefined : parseChatIndex(localText);
		const local = new Map((localIndex?.sessions ?? []).map(meta => [meta.id, meta]));

		// Attachments are named by their content's hash: one already here is the same bytes.
		for (const relative of check.attachments) {
			const target = join(historyRoot, relative);
			if (await plain(relative) && !(await exists(target))) {
				await place(join(stage, relative), target);
			}
		}

		const copied: string[] = [];
		for (const id of ids) {
			const files = check.sessions.get(id) ?? [];
			const log = `sessions/${id}.jsonl`;
			if (!files.includes(log)) {
				failed.push({ id, error: 'The machine has no saved messages for this chat.' });
				continue;
			}
			// A chat here with this id that this machine did not bring: never written over.
			const known = local.get(id);
			const here = await exists(join(historyRoot, log));
			if (here && !known?.machine || !mayReplaceLocalChat(known, machine.id)) {
				failed.push({ id, error: 'A chat with this id is already on this computer; it was left as it is.' });
				continue;
			}
			try {
				for (const relative of files) {
					if (!(await plain(relative))) {
						throw new Error('The copy of this chat is not a plain file.');
					}
				}
				// The log last: a chat counts as here once its log is.
				for (const relative of [...files.filter(file => file !== log), log]) {
					await place(join(stage, relative), join(historyRoot, relative));
				}
				// What the machine no longer has (a sent draft, a finished reply) goes here too.
				for (const ext of ['draft.json', 'partial.json']) {
					if (!files.includes(`sessions/${id}.${ext}`)) {
						await fs.rm(join(sessionsDir, `${id}.${ext}`), { force: true });
					}
				}
				copied.push(id);
			} catch (error) {
				failed.push({ id, error: error instanceof Error ? error.message : String(error) });
			}
		}

		if (copied.length && !(localText !== undefined && !localIndex)) {
			// Read again just before writing: the history service writes this file too, and merges the same way.
			const current = await fs.readFile(indexFile, 'utf8').then(parseChatIndex, () => undefined);
			const merge = mergeFetchedChats(current ?? localIndex, options.remoteIndex, copied, machine);
			if (merge.index) {
				await writeFileAtomic(indexFile, JSON.stringify(merge.index), 0o644);
			}
		}
		// An index that cannot be read is left alone: the history service rebuilds it from the logs.
		return { chatIds: copied, failed };
	} finally {
		await fs.rm(stage, { recursive: true, force: true });
	}
}
