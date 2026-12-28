/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { ILogService } from '../../log/common/log.js';
import { AwakeThermalState, decideAwake, DEFAULT_AWAKE_PREFS, IAwakeLease, IAwakePrefs, IAwakeState, IVoltAwakeService, LidCapability } from '../common/voltAwake.js';
import { IAwakeLidBackend, UnsupportedLidBackend } from './awakeBackend.js';
import { DarwinLidBackend } from './awakeDarwin.js';
import { realAwakeExec } from './awakeExec.js';
import { LinuxLidBackend } from './awakeLinux.js';
import { AwakeRegistry, createProcessProbe, defaultAwakeDir } from './awakeRegistry.js';
import { Win32LidBackend } from './awakeWin32.js';

/**
 * What the process hosting the service knows about the computer's power and how it holds off idle sleep: Electron's
 * powerMonitor and powerSaveBlocker in the app's main process, the OS's own commands in the agent server.
 */
export interface IAwakePowerHost extends IDisposable {
	/** The power source or the heat changed. */
	readonly onDidChange: Event<void>;
	isOnBattery(): boolean;
	thermal(): AwakeThermalState;
	/**
	 * The computer's own charge, when the host reads it itself. It then wins over what the windows report: a browser
	 * page's battery is the phone's or the laptop's it runs on, not this computer's.
	 */
	batteryPercent?(): number | undefined;
	/** Reads again what the host polls. Called when work starts and on every tick while it lasts. */
	refresh?(): Promise<void>;
	setIdleBlocker(on: boolean): void;
}

/** Makes the lid backend; tests pass their own. */
export function createLidBackend(logService: ILogService, owner: string): IAwakeLidBackend {
	const exec = realAwakeExec;
	const probe = createProcessProbe(exec);
	const ctx = { exec, probe, registry: new AwakeRegistry(defaultAwakeDir(), probe), log: logService, owner };
	return process.platform === 'darwin' ? new DarwinLidBackend(ctx)
		: process.platform === 'win32' ? new Win32LidBackend(ctx)
			: process.platform === 'linux' ? new LinuxLidBackend(ctx)
				: new UnsupportedLidBackend('Lid-Closed Mode is not available on this system.');
}

/** Renderers heartbeat every 30 s; a window silent for this long (hung, crashed) stops counting. */
const LEASE_TTL_MS = 2 * 60_000;
const TICK_MS = 30_000;
const RENEW_MS = 60_000;
const SHUTDOWN_WAIT_MS = 5_000;

interface IWindowLease {
	readonly lease: IAwakeLease;
	readonly at: number;
}

/**
 * Keeps the computer awake while agents work, and with Lid-Closed Mode on, with the lid shut.
 *
 * Every window reports its busy chats ({@link setLease}); this sums them, decides with
 * {@link decideAwake}, holds idle sleep off through its {@link IAwakePowerHost}, and asks the platform
 * backend for the lid. Everything is released when agents finish (after a grace period), on a
 * battery/thermal floor, at the hard cap, and when Volt quits; the backends' recovery paths cover a crash.
 */
export class VoltAwakeService extends Disposable implements IVoltAwakeService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<IAwakeState>());
	readonly onDidChange = this._onDidChange.event;

	private readonly leases = new Map<number, IWindowLease>();
	private prefs: IAwakePrefs = DEFAULT_AWAKE_PREFS;
	private readonly backend: IAwakeLidBackend;
	private capability: LidCapability = { kind: 'checking' };
	private idleHeld = false;
	private lidHeld = false;
	private lidClosed: boolean | undefined;
	private lastBusyAt: number | undefined;
	private episodeStartedAt: number | undefined;
	/** The episode in which taking the lid failed; no retry until the next one. */
	private lidFailedEpisode: number | undefined;
	private snoozed = false;
	private lastRenew = 0;
	private lastError: string | undefined;
	private setupPromptClaimed = false;
	private state: IAwakeState;
	private tick: ReturnType<typeof setInterval> | undefined;
	/** Backend calls run one at a time, in order. */
	private queue: Promise<unknown> = Promise.resolve();
	private readonly ready: Promise<void>;

	constructor(
		private readonly power: IAwakePowerHost,
		private readonly logService: ILogService,
		backend: IAwakeLidBackend,
	) {
		super();
		this._register(power);
		this.backend = this._register(backend);
		this._register(this.backend.onDidChangeLid(closed => {
			this.lidClosed = closed;
			this.publish();
		}));
		this.state = this.snapshot();
		this._register(power.onDidChange(() => this.evaluate()));
		this._register(toDisposable(() => this.stopTick()));

		// A Volt that crashed or was killed may have left the lid setting changed; undo that first.
		this.ready = this.enqueue(async () => {
			try {
				await this.backend.reconcile();
			} catch (err) {
				this.lastError = errorMessage(err);
				this.logService.warn('[volt awake] startup recovery failed', err);
			}
			await this.probe();
		});
	}

	async getState(): Promise<IAwakeState> {
		return this.state;
	}

	async setLease(windowId: number, lease: IAwakeLease, prefs: IAwakePrefs): Promise<void> {
		const lidModeTurnedOn = prefs.lidClosedMode && !this.prefs.lidClosedMode;
		this.prefs = prefs;
		this.leases.set(windowId, { lease, at: Date.now() });
		if (lidModeTurnedOn) {
			this.lidFailedEpisode = undefined;
			void this.enqueue(() => this.probe());
		}
		this.evaluate();
	}

	async allowSleepNow(): Promise<void> {
		this.snoozed = true;
		this.logService.info('[volt awake] sleep allowed until agents finish');
		this.evaluate();
	}

	async setUpLidClosedMode(): Promise<LidCapability> {
		return this.enqueue(async () => {
			try {
				await this.backend.setUp();
				this.lastError = undefined;
				this.lidFailedEpisode = undefined;
			} catch (err) {
				this.lastError = errorMessage(err);
				this.logService.warn('[volt awake] Lid-Closed Mode setup failed', err);
			}
			await this.probe();
			this.evaluate();
			return this.capability;
		});
	}

	async removeLidClosedModePermission(): Promise<LidCapability> {
		return this.enqueue(async () => {
			try {
				await this.backend.removeSetup();
				this.lastError = undefined;
			} catch (err) {
				this.lastError = errorMessage(err);
			}
			await this.probe();
			return this.capability;
		});
	}

	async refreshCapability(): Promise<LidCapability> {
		return this.enqueue(async () => {
			this.lidFailedEpisode = undefined;
			await this.probe();
			this.evaluate();
			return this.capability;
		});
	}

	async claimSetupPrompt(): Promise<boolean> {
		if (this.setupPromptClaimed) {
			return false;
		}
		this.setupPromptClaimed = true;
		return true;
	}

	/** A window closed, crashed or disconnected: what it reported no longer counts. */
	dropWindow(windowId: number): void {
		if (this.leases.delete(windowId)) {
			this.evaluate();
		}
	}

	private async probe(): Promise<void> {
		try {
			this.capability = await this.backend.probe();
		} catch (err) {
			this.capability = { kind: 'unsupported', detail: errorMessage(err) };
		}
		this.publish();
	}

	/** Recomputes what to hold and applies it. Cheap when nothing changed. */
	private evaluate(): void {
		void this.ready.then(() => this.enqueue(() => this.apply()));
	}

	private async apply(): Promise<void> {
		const now = Date.now();
		let working = 0;
		let battery: number | undefined;
		if (this.power.refresh && (this.leases.size || this.lastBusyAt !== undefined)) {
			await this.power.refresh().catch(err => this.logService.warn('[volt awake] could not read the power state', err));
		}
		for (const [id, entry] of this.leases) {
			if (now - entry.at > LEASE_TTL_MS) {
				this.leases.delete(id);
				continue;
			}
			working += entry.lease.working;
			if (entry.lease.batteryPercent !== undefined) {
				battery = battery === undefined ? entry.lease.batteryPercent : Math.min(battery, entry.lease.batteryPercent);
			}
		}
		if (this.power.batteryPercent) {
			battery = this.power.batteryPercent();
		}
		if (working > 0) {
			this.lastBusyAt = now;
		} else if (this.snoozed) {
			// "Allow sleep now" lasts until every agent has finished; the next run holds again.
			this.snoozed = false;
			this.lastBusyAt = undefined;
		}
		const inGrace = this.lastBusyAt !== undefined && now - this.lastBusyAt < this.prefs.graceMinutes * 60_000;
		const engaged = working > 0 || inGrace;
		if (engaged && this.episodeStartedAt === undefined) {
			this.episodeStartedAt = now;
			if (this.prefs.lidClosedMode) {
				await this.probe(); // a new stretch of work: the setup or another app's setting may have changed
			}
		} else if (!engaged) {
			this.episodeStartedAt = undefined;
		}

		const decision = decideAwake({
			now,
			prefs: this.prefs,
			working,
			lastBusyAt: this.lastBusyAt,
			episodeStartedAt: this.episodeStartedAt,
			snoozed: this.snoozed,
			onBattery: this.power.isOnBattery(),
			batteryPercent: battery,
			thermal: this.power.thermal(),
		});

		this.setIdleBlocker(decision.idle);

		if (decision.lid && this.lidFailedEpisode !== this.episodeStartedAt) {
			try {
				const held = await this.backend.hold(this.capability);
				if (!held && this.capability.kind === 'ready') {
					await this.probe(); // ready but refused: another app owns the setting
				}
				if (held && !this.lidHeld) {
					this.lastError = undefined;
				}
				this.lidHeld = held;
				if (held && now - this.lastRenew >= RENEW_MS) {
					this.lastRenew = now;
					await this.backend.renew();
				}
			} catch (err) {
				this.lidHeld = false;
				this.lidFailedEpisode = this.episodeStartedAt;
				this.lastError = errorMessage(err);
				this.logService.warn('[volt awake] Lid-Closed Mode could not hold', err);
				await this.probe();
			}
		} else if (!decision.lid) {
			await this.releaseLid();
		}

		// Only work (or its grace period) needs re-deciding on a timer, and a working lease that goes stale is dropped by
		// the same tick. Idle leases hold nothing: they no longer keep a 30 s timer running in main at rest.
		if (engaged) {
			this.startTick();
		} else {
			this.stopTick();
		}
		this.publish(decision.idle || this.lidHeld ? (this.lidHeld ? 'lid' : 'idle') : 'none', decision.reason, decision.blockedBy, working, battery);
	}

	private async releaseLid(): Promise<void> {
		// Always ask: a partial hold (caffeinate on macOS) has no `lidHeld` but still needs stopping.
		try {
			await this.backend.release();
		} catch (err) {
			this.lastError = errorMessage(err);
			this.logService.error('[volt awake] could not undo Lid-Closed Mode', err);
		}
		this.lidHeld = false;
	}

	private setIdleBlocker(on: boolean): void {
		if (on === this.idleHeld) {
			return;
		}
		this.idleHeld = on;
		this.power.setIdleBlocker(on);
		this.logService.info(on ? '[volt awake] holding off idle sleep while agents work' : '[volt awake] idle sleep allowed again');
	}

	/** Lets go of everything (the host is quitting), waiting a few seconds at most. */
	releaseAll(): Promise<void> {
		this.leases.clear();
		this.setIdleBlocker(false);
		const release = this.enqueue(() => this.releaseLid());
		return Promise.race([release, new Promise<void>(resolve => setTimeout(resolve, SHUTDOWN_WAIT_MS))]);
	}

	private enqueue<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.catch(() => undefined);
		return run;
	}

	private startTick(): void {
		this.tick ??= setInterval(() => this.evaluate(), TICK_MS);
	}

	private stopTick(): void {
		if (this.tick) {
			clearInterval(this.tick);
			this.tick = undefined;
		}
	}

	private publish(tier = this.state.tier, reason = this.state.reason, blockedBy = this.state.blockedBy, working = this.state.working, batteryPercent = this.state.batteryPercent): void {
		const next = this.snapshot(tier, reason, blockedBy, working, batteryPercent);
		if (!equals(next, this.state)) {
			this.state = next;
			this._onDidChange.fire(next);
		}
	}

	private snapshot(tier: IAwakeState['tier'] = 'none', reason: IAwakeState['reason'] = 'none', blockedBy?: IAwakeState['blockedBy'], working = 0, batteryPercent?: number): IAwakeState {
		return {
			tier,
			reason,
			blockedBy,
			lid: this.capability,
			lidClosed: this.lidHeld ? this.lidClosed : undefined,
			working,
			onBattery: this.power.isOnBattery(),
			batteryPercent,
			lastError: this.lastError,
		};
	}
}

export function toThermal(state: string | undefined): AwakeThermalState {
	return state === 'nominal' || state === 'fair' || state === 'serious' || state === 'critical' ? state : 'unknown';
}

function errorMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
