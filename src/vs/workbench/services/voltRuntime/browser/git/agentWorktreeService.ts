/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { join, normalize } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { IVoltStdioService, runGitThrough } from '../../../../../platform/voltStdio/common/voltStdio.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../common/contributions.js';
import { IPathService } from '../../../path/common/pathService.js';
import { IAgentHistoryService } from '../../common/history/agentHistory.js';
import {
	AgentWorktreeTarget,
	IAgentWorktreeService,
	ICreatedAgentWorktree,
	IEnsuredAgentWorktree,
	IGitRunResult,
	IManagedWorktreeRef,
	IReleasedWorktreeBranch,
	IWorktreeFiles,
	archivedWorktreeCandidates,
	settledWorktreeCandidates,
	branchNameFromTitle,
	createAgentWorktree,
	ensureAgentWorktree,
	releaseWorktreeBranch,
	removeAgentWorktree,
	serializeForRepo,
	WorktreeRemoval,
} from '../../common/git/agentWorktree.js';

const GIT_TIMEOUT_MS = 180_000;

export class AgentWorktreeService implements IAgentWorktreeService {

	declare readonly _serviceBrand: undefined;

	private rootPath: string | undefined;

	constructor(
		@IVoltStdioService private readonly stdio: IVoltStdioService,
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IAgentHistoryService private readonly history: IAgentHistoryService,
		@ILogService private readonly logService: ILogService,
	) { }

	async create(repoRoot: string, target?: AgentWorktreeTarget): Promise<ICreatedAgentWorktree> {
		return createAgentWorktree({
			run: (cwd, args) => this.git(cwd, args),
			files: this.files(),
			repoRoot,
			worktreesRoot: this.worktreesRoot(),
			target,
		});
	}

	async ensure(repoRoot: string, path: string, branch: string): Promise<IEnsuredAgentWorktree> {
		return ensureAgentWorktree({
			run: (cwd, args) => this.git(cwd, args),
			files: this.files(),
			repoRoot,
			worktreesRoot: this.worktreesRoot(),
			path,
			branch,
		});
	}

	async pruneArchived(): Promise<void> {
		await this.history.whenReady;
		await this.pruneKeepingBranches(archivedWorktreeCandidates(this.owners(), this.worktreesRoot()), 'archived');
	}

	async pruneSettled(): Promise<void> {
		await this.history.whenReady;
		await this.pruneKeepingBranches(settledWorktreeCandidates(this.owners(), this.worktreesRoot()), 'settled');
	}

	private owners(): IManagedWorktreeRef[] {
		return this.history.list({ includeArchived: true }).map(meta => ({
			sessionId: meta.id,
			path: meta.worktreePath,
			branch: meta.worktreeBranch,
			archived: meta.archived,
			settled: meta.settled,
			running: meta.status === 'running',
			updatedAt: meta.updatedAt,
			workspaceFolder: meta.workspaceFolder,
		}));
	}

	/** Clean checkouts only: a dirty one stays, and its branch always does, so the next prompt can recreate it. */
	private async pruneKeepingBranches(candidates: readonly IManagedWorktreeRef[], why: string): Promise<void> {
		const worktreesRoot = this.worktreesRoot();
		for (const candidate of candidates) {
			const repoRoot = candidate.workspaceFolder;
			const path = candidate.path;
			const branch = candidate.branch;
			if (!repoRoot || !path || !branch) {
				continue;
			}
			try {
				const result = await removeAgentWorktree({
					run: (cwd, args) => this.git(cwd, args),
					files: this.files(),
					repoRoot,
					worktreesRoot,
					path,
					branch,
					deleteBranch: false,
					force: false,
				});
				if (result === 'removed') {
					this.logService.info(`[agent worktree] removed ${path} of ${why} chat ${candidate.sessionId}; ${branch} stays`);
				} else if (result === 'dirty') {
					this.logService.info(`[agent worktree] kept ${path} of ${why} chat ${candidate.sessionId}: it has uncommitted changes`);
				}
			} catch (err) {
				this.logService.warn(`[agent worktree] could not prune ${path}`, err);
			}
		}
	}

	async removeForDeletedChat(repoRoot: string | undefined, path: string | undefined, branch: string | undefined): Promise<void> {
		if (!repoRoot || !path || !branch) {
			return;
		}
		// Chats can share a checkout; it goes with the last of them (the deleted chat is still listed here).
		await this.history.whenReady;
		if (this.history.list({ includeArchived: true }).filter(meta => meta.worktreePath && normalize(meta.worktreePath) === normalize(path)).length > 1) {
			return;
		}
		try {
			await removeAgentWorktree({
				run: (cwd, args) => this.git(cwd, args),
				files: this.files(),
				repoRoot,
				worktreesRoot: this.worktreesRoot(),
				path,
				branch,
				deleteBranch: true,
				force: true,
			});
		} catch (err) {
			this.logService.warn(`[agent worktree] could not remove ${path}`, err);
		}
	}

	async remove(repoRoot: string, path: string, branch: string, options: { readonly deleteBranch: boolean; readonly force: boolean; readonly ownsBranch?: boolean }): Promise<WorktreeRemoval> {
		return removeAgentWorktree({
			run: (cwd, args) => this.git(cwd, args),
			files: this.files(),
			repoRoot,
			worktreesRoot: this.worktreesRoot(),
			path,
			branch,
			...options,
		});
	}

	async releaseBranch(repoRoot: string, branch: string): Promise<(IReleasedWorktreeBranch & { readonly sessionId?: string }) | undefined> {
		await this.history.whenReady;
		const ownerOf = (path: string) => this.history.list({ includeArchived: true })
			.filter(meta => meta.worktreePath && normalize(meta.worktreePath) === normalize(path))
			.sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || b.updatedAt - a.updatedAt)[0];
		const released = await releaseWorktreeBranch({
			run: (cwd, args) => this.git(cwd, args),
			repoRoot,
			worktreesRoot: this.worktreesRoot(),
			branch,
			nameHint: path => branchNameFromTitle(ownerOf(path)?.title),
		});
		if (!released) {
			return undefined;
		}
		const owner = ownerOf(released.path);
		if (owner) {
			this.history.open(owner.id).setMeta({ worktreeBranch: released.branch });
		}
		this.logService.info(`[agent worktree] ${released.path} moved from ${branch} to ${released.branch} so ${repoRoot} can check it out`);
		return { ...released, sessionId: owner?.id };
	}

	serialize<T>(repoRoot: string, work: () => Promise<T>): Promise<T> {
		return serializeForRepo((cwd, args) => this.git(cwd, args), repoRoot, work);
	}

	private worktreesRoot(): string {
		if (!this.rootPath) {
			const home = this.pathService.userHome({ preferLocal: true });
			this.rootPath = join(home.fsPath, '.volt', 'worktrees');
		}
		return this.rootPath;
	}

	private files(): IWorktreeFiles {
		return {
			exists: path => this.fileService.exists(URI.file(path)),
			ensureDir: async path => { await this.fileService.createFolder(URI.file(path)); },
			remove: async path => {
				try {
					await this.fileService.del(URI.file(path), { recursive: true });
				} catch (err) {
					if (!(err instanceof FileOperationError) || err.fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) {
						throw err;
					}
				}
			},
		};
	}

	async git(cwd: string, args: readonly string[]): Promise<IGitRunResult> {
		// HostGit: creating, listing and removing worktrees never runs the repository's hooks (post-checkout).
		const result = await runGitThrough(this.stdio, { id: `git-${generateUuid().slice(0, 8)}`, cwd, args: ['--no-pager', ...args], timeoutMs: GIT_TIMEOUT_MS });
		return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.error && !result.stderr.includes(result.error) ? `${result.stderr}\n${result.error}`.trim() : result.stderr };
	}
}

class AgentWorktreeRetentionContribution extends Disposable {
	static readonly ID = 'workbench.contrib.agentWorktreeRetention';

	constructor(
		@IAgentHistoryService history: IAgentHistoryService,
		@IAgentWorktreeService worktrees: IAgentWorktreeService,
	) {
		super();
		// Settled: also catches chats settled elsewhere and checkouts that were dirty when they settled.
		void history.whenReady.then(async () => {
			await worktrees.pruneArchived();
			await worktrees.pruneSettled();
		});
	}
}

registerSingleton(IAgentWorktreeService, AgentWorktreeService, InstantiationType.Delayed);
registerWorkbenchContribution2(AgentWorktreeRetentionContribution.ID, AgentWorktreeRetentionContribution, WorkbenchPhase.Eventually);
