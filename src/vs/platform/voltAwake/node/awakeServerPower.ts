/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ChildProcess, spawn } from 'child_process';
import { promises as fs } from 'fs';
import { Emitter } from '../../../base/common/event.js';
import { join } from '../../../base/common/path.js';
import { ILogService } from '../../log/common/log.js';
import { AwakeThermalState, IAwakePowerReading, parsePmsetBattery, parseSysfsBatteries, parseWin32Battery } from '../common/voltAwake.js';
import { AwakeExec, realAwakeExec } from './awakeExec.js';
import { IAwakePowerHost } from './voltAwakeService.js';

/** The command that holds off idle sleep for as long as it runs, per OS; undefined where there is none. */
export function idleBlockerCommand(platform: NodeJS.Platform, pid: number): { readonly file: string; readonly args: readonly string[] } | undefined {
	if (platform === 'darwin') {
		// -i: no idle sleep; -w: let go by itself when this process is gone, however it went.
		return { file: '/usr/bin/caffeinate', args: ['-i', '-w', String(pid)] };
	}
	if (platform === 'linux') {
		return { file: 'systemd-inhibit', args: ['--what=idle', '--who=Volt', '--why=Agents are working', '--mode=block', 'tail', `--pid=${pid}`, '-f', '/dev/null'] };
	}
	if (platform === 'win32') {
		// ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held by the PowerShell process while this one lives.
		const script = `$t = Add-Type -PassThru -Name P -Namespace VoltAwake -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'; [void]$t::SetThreadExecutionState(2147483649); while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 5 }`;
		return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', script] };
	}
	return undefined;
}

export interface IServerPowerHostOptions {
	readonly platform?: NodeJS.Platform;
	readonly exec?: AwakeExec;
	/** Starts the idle blocker; tests pass their own. */
	readonly spawnBlocker?: (file: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'on' | 'exitCode'>;
	/** Linux: where the batteries are. */
	readonly powerSupplyDir?: string;
}

/**
 * The agent server's view of the computer's power: no Electron here, so the power source and the charge come from the
 * OS's own commands (read when work starts and on every tick while it lasts, never at rest), and idle sleep is held off
 * by a small OS process that ends with the server.
 */
export class ServerPowerHost implements IAwakePowerHost {

	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange = this._onDidChange.event;

	private reading: IAwakePowerReading = { onBattery: false, batteryPercent: undefined };
	private blocker: Pick<ChildProcess, 'kill' | 'on' | 'exitCode'> | undefined;
	private readonly platform: NodeJS.Platform;
	private readonly exec: AwakeExec;

	constructor(private readonly logService: ILogService, private readonly options: IServerPowerHostOptions = {}) {
		this.platform = options.platform ?? process.platform;
		this.exec = options.exec ?? realAwakeExec;
	}

	isOnBattery(): boolean {
		return this.reading.onBattery;
	}

	/** The server has no reading of the heat; the OS's own thermal protection still applies. */
	thermal(): AwakeThermalState {
		return 'unknown';
	}

	batteryPercent(): number | undefined {
		return this.reading.batteryPercent;
	}

	async refresh(): Promise<void> {
		this.reading = await this.read();
	}

	private async read(): Promise<IAwakePowerReading> {
		if (this.platform === 'darwin') {
			const result = await this.exec('/usr/bin/pmset', ['-g', 'batt'], { timeoutMs: 5000 });
			return result.code === 0 ? parsePmsetBattery(result.stdout) : this.reading;
		}
		if (this.platform === 'linux') {
			const dir = this.options.powerSupplyDir ?? '/sys/class/power_supply';
			const batteries: { status: string; capacity: string }[] = [];
			for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
				const type = await fs.readFile(join(dir, name, 'type'), 'utf8').catch(() => '');
				if (type.trim() === 'Battery') {
					batteries.push({
						status: await fs.readFile(join(dir, name, 'status'), 'utf8').catch(() => ''),
						capacity: await fs.readFile(join(dir, name, 'capacity'), 'utf8').catch(() => ''),
					});
				}
			}
			return parseSysfsBatteries(batteries);
		}
		if (this.platform === 'win32') {
			const result = await this.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Battery | Select-Object -First 1 | ForEach-Object { "$($_.BatteryStatus) $($_.EstimatedChargeRemaining)" }'], { timeoutMs: 10000 });
			return result.code === 0 ? parseWin32Battery(result.stdout) : this.reading;
		}
		return this.reading;
	}

	setIdleBlocker(on: boolean): void {
		if (!on) {
			this.blocker?.kill();
			this.blocker = undefined;
			return;
		}
		if (this.blocker && this.blocker.exitCode === null) {
			return;
		}
		const command = idleBlockerCommand(this.platform, process.pid);
		if (!command) {
			return;
		}
		const child = (this.options.spawnBlocker ?? ((file, args) => spawn(file, [...args], { stdio: 'ignore', windowsHide: true })))(command.file, command.args);
		child.on('error', err => this.logService.warn('[volt awake] could not hold off idle sleep', err));
		this.blocker = child;
	}

	dispose(): void {
		this.setIdleBlocker(false);
		this._onDidChange.dispose();
	}
}
