/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IVoltDevicesService = createDecorator<IVoltDevicesService>('voltDevicesService');
export const VOLT_DEVICES_CHANNEL_NAME = 'voltDevices';

export const LOCAL_DEVICE_HOST_ID = 'local';

export type VoltDevicePlatform = 'ios' | 'android';
export type VoltDeviceKind = 'simulator' | 'emulator' | 'physical';
export type VoltDeviceState = 'booted' | 'booting' | 'shutdown' | 'offline' | 'unauthorized' | 'unknown';
/** A foldable's hinge: closed on its cover screen, half open like a laptop, or flat open. */
export type VoltDevicePosture = 'folded' | 'halfOpen' | 'open';
/** The system's light or dark mode, which apps that follow it draw in. */
export type VoltDeviceAppearance = 'light' | 'dark';
/** The system text size apps that follow it draw in (iOS Dynamic Type, Android font scale). */
export type VoltDeviceTextSize = 'small' | 'default' | 'large' | 'extra-large';
export type VoltDeviceButton = 'home' | 'back' | 'appSwitch' | 'lock' | 'volumeUp' | 'volumeDown' | 'siri' | 'enter' | 'delete';

/** How to reach another machine's simulators: `ssh [-p port] [-i identity] [user@]host`. Keys only; never a password. */
export interface IVoltSshTarget {
	readonly host: string;
	readonly user?: string;
	readonly port?: number;
	readonly identityFile?: string;
}

/** A machine whose simulators and emulators Volt drives: this one, or one reached over SSH. */
export interface IVoltDeviceHost {
	readonly id: string;
	readonly label: string;
	readonly ssh?: IVoltSshTarget;
	/** The Android SDK on that machine, when it is not on its PATH or in the default place. */
	readonly androidSdk?: string;
}

export interface IVoltDeviceRef {
	readonly platform: VoltDevicePlatform;
	/** iOS: the simulator's UDID. Android: the AVD name for emulators, the adb serial for devices. */
	readonly id: string;
}

export interface IVoltDevice extends IVoltDeviceRef {
	readonly hostId: string;
	readonly name: string;
	readonly kind: VoltDeviceKind;
	readonly state: VoltDeviceState;
	/** "iOS 18.5", "Android 15 (API 35)". */
	readonly runtime?: string;
	/** Android: the adb serial while it runs (emulator-5554). */
	readonly serial?: string;
	/** iOS: the device type identifier's last part, e.g. "iPhone-16". */
	readonly model?: string;
	readonly foldable?: boolean;
}

export interface IVoltDeviceList {
	readonly devices: readonly IVoltDevice[];
	/** Tools that are missing or failed, phrased for the user ("adb not found: install Android platform-tools"). */
	readonly problems: readonly string[];
}

export type VoltDeviceInput =
	| { readonly kind: 'tap'; readonly x: number; readonly y: number }
	/** Deletes `count` characters before the end of the focused field. */
	| { readonly kind: 'clear'; readonly count: number }
	| { readonly kind: 'swipe'; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly durationMs?: number }
	| { readonly kind: 'type'; readonly text: string }
	| { readonly kind: 'button'; readonly button: VoltDeviceButton };

export interface IVoltDeviceScreen {
	/** The image, base64: a VSBuffer inside an object does not survive the IPC channel. PNG unless `format` says otherwise. */
	readonly imageBase64: string;
	readonly format?: 'png' | 'jpeg';
	/** Pixel size of the screen (and of the image, unless `imageWidth` says it was shrunk). */
	readonly width: number;
	readonly height: number;
	/** Set when the image is a scaled copy of the screen (the caller asked for `maxSide`). */
	readonly imageWidth?: number;
	readonly imageHeight?: number;
	/**
	 * Screen pixels per input unit: input on iOS is in points (2 or 3 px each), on Android in
	 * pixels (1).
	 */
	readonly scale: number;
}

/** The screen's accessibility tree as the platform tool printed it (parsed in `deviceUi.ts`). */
export interface IVoltDeviceUi {
	/** `uiautomator`: Android's XML dump. `axe` / `idb`: the iOS simulator's JSON element tree. */
	readonly format: 'uiautomator' | 'axe' | 'idb';
	readonly data: string;
}
/** 3D bodies for the live preview, converted offline to glTF; see `readDeviceModel`. */
export const VOLT_DEVICE_MODEL_IDS = ['iphone-duo', 'iphone-18-pro', 'iphone-18-pro-max', 'ipad-pro-13-m5', 'ipad-pro-13-m5-magic-keyboard'] as const;
export type VoltDeviceModelId = typeof VOLT_DEVICE_MODEL_IDS[number];

export function isVoltDeviceModelId(value: unknown): value is VoltDeviceModelId {
	return typeof value === 'string' && (VOLT_DEVICE_MODEL_IDS as readonly string[]).includes(value);
}

export interface IVoltDeviceBootOptions {
	/**
	 * False returns as soon as the boot started (iOS: `simctl boot` succeeded) with 'booting', so a
	 * live stream can show the boot itself. Default true: wait until the device is ready.
	 */
	readonly waitUntilReady?: boolean;
}

/** Where the window reads a live stream: the hub's base URL and the id its stream client takes. */
export interface IVoltDeviceStream {
	/** `http://127.0.0.1:<port>/<token>`: the hub's routes (`/vendor/serve-sim/...`, `/vendor/serve-emu/...`) go after it. */
	readonly origin: string;
	/** iOS: the simulator's UDID. Android: the adb serial (emulator-5554), which serve-emu takes as `device`. */
	readonly streamId: string;
}

export interface IVoltDevicePostures {
	readonly supported: readonly VoltDevicePosture[];
	readonly current?: VoltDevicePosture;
}

/**
 * iOS simulators (`xcrun simctl`) and Android emulators and devices (`adb`, `emulator`), on this
 * machine or another one over SSH. Lives in the main process: the workbench is sandboxed.
 */
export interface IVoltDevicesService {
	readonly _serviceBrand: undefined;

	listDevices(host: IVoltDeviceHost): Promise<IVoltDeviceList>;
	/** Boots the device and waits until it is ready, up to `timeoutMs` (see `options`). Resolves with its state then. */
	boot(host: IVoltDeviceHost, device: IVoltDeviceRef, timeoutMs?: number, options?: IVoltDeviceBootOptions): Promise<VoltDeviceState>;
	shutdown(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<void>;
	/** `maxSide` > 0 asks for a JPEG no bigger than that, which is much cheaper to make and to send than the full-size PNG. */
	screenshot(host: IVoltDeviceHost, device: IVoltDeviceRef, maxSide?: number): Promise<IVoltDeviceScreen>;
	/** Coordinates are in input units (see `IVoltDeviceScreen.scale`). */
	input(host: IVoltDeviceHost, device: IVoltDeviceRef, input: VoltDeviceInput): Promise<void>;
	/** The accessibility tree of what is on screen (Android: uiautomator; iOS: AXe or idb). Frames are in input units. */
	describeUi(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<IVoltDeviceUi>;
	/** A `.app` (iOS simulator) or `.apk` (Android) on this machine; copied over first for a remote host. */
	installApp(host: IVoltDeviceHost, device: IVoltDeviceRef, path: string): Promise<void>;
	/** A bundle id / package name (optionally `package/.Activity`), or a URL to open. */
	launchApp(host: IVoltDeviceHost, device: IVoltDeviceRef, target: string): Promise<void>;
	getPostures(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<IVoltDevicePostures>;
	setPosture(host: IVoltDeviceHost, device: IVoltDeviceRef, posture: VoltDevicePosture): Promise<void>;
	/** Light or dark mode now; undefined when the device cannot say (Android's automatic night mode). */
	getAppearance(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<VoltDeviceAppearance | undefined>;
	/** Switches the system to light or dark mode (simctl ui appearance, cmd uimode night); apps that follow it redraw. */
	setAppearance(host: IVoltDeviceHost, device: IVoltDeviceRef, appearance: VoltDeviceAppearance): Promise<void>;
	/** Sets the system text size (simctl ui content_size, Android's font_scale); apps that follow it redraw. */
	setTextSize(host: IVoltDeviceHost, device: IVoltDeviceRef, size: VoltDeviceTextSize): Promise<void>;
	/**
	 * Streams an iOS simulator (booted or booting) or a booted Android emulator on this machine
	 * through Expo's device hub, installed and started on first use. The window reads video and
	 * sends touches there itself.
	 */
	attachStream(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<IVoltDeviceStream>;
	/**
	 * Installs (once) and starts the device hub without attaching anything, so the first
	 * `attachStream` does not wait for it. Only on a Mac; never rejects.
	 */
	prewarmStream(): Promise<void>;
	/**
	 * Installs AXe with Homebrew on the host (`brew install cameroncooke/axe/axe`), for touches and
	 * typing on iOS simulators. Rejects when Homebrew is missing.
	 */
	installIosInputTool(host: IVoltDeviceHost): Promise<void>;
	/** A 3D model's glTF binary as base64, or undefined when it is not on this machine. */
	readDeviceModel(id: VoltDeviceModelId): Promise<string | undefined>;
	/**
	 * The app in front: a bundle id (iOS, "com.apple.springboard" on the home screen) or package
	 * (Android). Undefined when it cannot be told cheaply (an iOS simulator Volt has not streamed).
	 */
	foregroundApp(host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<string | undefined>;
	/**
	 * Hides Simulator.app on this Mac when it is open (Expo and `flutter emulators` open it): Volt
	 * shows the simulator itself. The simulators keep running; it never quits the app.
	 */
	hideSimulatorApp(): Promise<void>;
}

/**
 * The service for a page served by the machine that runs the devices: there `attachStream` answers
 * with a path on that server (the hub's loopback address means nothing to a page elsewhere), which
 * becomes a URL of the page's own origin here.
 */
export function withPageStreamOrigin(service: IVoltDevicesService, pageOrigin: string): IVoltDevicesService {
	return new Proxy(service, {
		get(target, key) {
			if (key !== 'attachStream') {
				return (target as unknown as Record<PropertyKey, unknown>)[key];
			}
			return async (host: IVoltDeviceHost, device: IVoltDeviceRef): Promise<IVoltDeviceStream> => {
				const stream = await target.attachStream(host, device);
				return stream.origin.startsWith('/') ? { ...stream, origin: `${pageOrigin}${stream.origin}` } : stream;
			};
		},
	});
}
