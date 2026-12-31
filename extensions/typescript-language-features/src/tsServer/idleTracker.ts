/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const checkIntervalMs = 60_000;

export interface IdleTrackerHost {
	/** How long without use counts as idle. 0 or less never does. */
	timeoutMs(): number;
	/** Whether the server is in use without requests reaching it, such as a file being read. */
	isInUse(): boolean;
	/** Called once per idle period; tracking has stopped by then. */
	onIdle(): void;
	now(): number;
}

/**
 * Tells when the TS server has had nothing to do for a while. A server keeps every project it ever
 * loaded in memory (gigabytes in a large repository) even when nobody has asked it anything for hours.
 */
export class IdleTracker {

	private lastUse = 0;
	private inFlight = 0;
	private generation = 0;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly host: IdleTrackerHost) { }

	/** Starts watching a server that was just started. */
	public start(): void {
		this.stop();
		this.lastUse = this.host.now();
		this.timer = setInterval(() => this.check(), checkIntervalMs);
	}

	public stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
		// Requests to the old server no longer count, whether or not they ever settle.
		this.generation++;
		this.inFlight = 0;
	}

	/** Counts a request as use from now until it settles. */
	public track(request: Promise<unknown>): void {
		const generation = this.generation;
		this.lastUse = this.host.now();
		this.inFlight++;
		const done = () => {
			if (generation === this.generation) {
				this.inFlight--;
				this.lastUse = this.host.now();
			}
		};
		request.then(done, done);
	}

	public check(): void {
		if (!this.timer) {
			return;
		}

		const now = this.host.now();
		if (this.inFlight > 0 || this.host.isInUse()) {
			this.lastUse = now;
			return;
		}

		const timeout = this.host.timeoutMs();
		if (timeout > 0 && now - this.lastUse >= timeout) {
			this.stop();
			this.host.onIdle();
		}
	}
}
