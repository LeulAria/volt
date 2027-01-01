/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// A button that carries its own action's progress: while the action runs the button shows a
// spinner in place of its label and takes no taps; when it is done a check stands there for a
// moment, and when it failed the button shakes once and says why. Its label stays laid out
// under the status the whole time (only faded), and its width is locked, so nothing beside the
// button moves. Only opacity and transform animate.

import './voltMobile.css';
import { $, addDisposableListener, append, getWindow } from '../../dom.js';
import { renderIcon } from '../iconLabel/iconLabels.js';
import { Codicon } from '../../../common/codicons.js';
import { Emitter, Event } from '../../../common/event.js';
import { Disposable, toDisposable } from '../../../common/lifecycle.js';
import { getVoltViewport } from './voltViewport.js';

export type VoltAsyncButtonState = 'idle' | 'busy' | 'success' | 'error';

/**
 * `start`: a tap. `resolve` / `reject`: the action ended. `cancel`: it ended with nothing to show
 * for it (neither a check nor an error). `settle`: the check or the error had its moment.
 */
export type VoltAsyncButtonEvent = 'start' | 'resolve' | 'reject' | 'cancel' | 'settle';

/**
 * The button's state after `event`. A tap starts the action only from rest or from a shown
 * error (a retry): never while it runs, and not during the check either, so one tap is one run.
 * An action's end counts only while it runs, and `settle` only ends a check or an error.
 */
export function nextVoltAsyncButtonState(state: VoltAsyncButtonState, event: VoltAsyncButtonEvent): VoltAsyncButtonState {
	switch (state) {
		case 'idle':
			return event === 'start' ? 'busy' : 'idle';
		case 'busy':
			return event === 'resolve' ? 'success' : event === 'reject' ? 'error' : event === 'cancel' ? 'idle' : 'busy';
		case 'success':
			return event === 'settle' ? 'idle' : 'success';
		case 'error':
			return event === 'settle' ? 'idle' : event === 'start' ? 'busy' : 'error';
	}
}

/** Whether the button takes a tap in `state`. */
export function voltAsyncButtonAcceptsTap(state: VoltAsyncButtonState): boolean {
	// A tap that leaves the state as it is (a run, or the check) is no tap at all.
	return nextVoltAsyncButtonState(state, 'start') !== state;
}

/** The check stays this long. */
export const VOLT_ASYNC_BUTTON_SUCCESS_MS = 900;
/** The error text stays this long, long enough to read a short sentence. */
export const VOLT_ASYNC_BUTTON_ERROR_MS = 2600;

export interface IVoltAsyncButtonOptions {
	/**
	 * The action. A rejected promise (or a throw) is a failure. Resolving to `false` ends it with
	 * neither a check nor an error (nothing was done); anything else is a success.
	 */
	readonly run: () => Promise<unknown> | unknown;
	/** What the button says after a failure. Defaults to the error's message. */
	readonly errorLabel?: (error: unknown) => string;
	/** Said to a screen reader while the action runs. */
	readonly busyLabel?: string;
	/** Said to a screen reader with the check. */
	readonly successLabel?: string;
	/** Listen for the button's own clicks. False when the owner calls `trigger` itself. Defaults to true. */
	readonly bindClick?: boolean;
	/** How long the check stays, in ms. */
	readonly successMs?: number;
}

export class VoltAsyncButton extends Disposable {

	private readonly status: HTMLElement;
	private readonly message: HTMLElement;
	private _state: VoltAsyncButtonState = 'idle';
	private timer: number | undefined;
	/** The run whose end still counts: a run that ends after the button moved on is ignored. */
	private run = 0;
	private lockedWidth = false;

	private readonly _onDidChangeState = this._register(new Emitter<VoltAsyncButtonState>());
	readonly onDidChangeState: Event<VoltAsyncButtonState> = this._onDidChangeState.event;

	private readonly _onDidSucceed = this._register(new Emitter<void>());
	/** Fired when the check has had its moment: the time to close what the button sat in. */
	readonly onDidSucceed: Event<void> = this._onDidSucceed.event;

	constructor(readonly element: HTMLElement, private readonly options: IVoltAsyncButtonOptions) {
		super();
		element.classList.add('volt-async-button');
		this.status = append(element, $('span.volt-async-button-status'));
		this.status.setAttribute('role', 'status');
		append(this.status, $('span.volt-async-button-spinner')).setAttribute('aria-hidden', 'true');
		const check = append(this.status, $('span.volt-async-button-check'));
		check.setAttribute('aria-hidden', 'true');
		check.appendChild(renderIcon(Codicon.check));
		this.message = append(this.status, $('span.volt-async-button-message'));
		if (options.bindClick !== false) {
			this._register(addDisposableListener(element, 'click', e => {
				e.preventDefault();
				e.stopPropagation();
				void this.trigger();
			}));
		}
		this._register(toDisposable(() => {
			this.clearTimer();
			this.unlockWidth();
			this.status.remove();
			element.classList.remove('volt-async-button', 'is-busy', 'is-success', 'is-error', 'reduced-motion');
			element.removeAttribute('aria-busy');
		}));
	}

	get state(): VoltAsyncButtonState {
		return this._state;
	}

	/** Runs the action as a tap would. Resolves when it ended (not when the check or the error is gone). */
	async trigger(): Promise<void> {
		if (this._store.isDisposed || !this.dispatch('start')) {
			return;
		}
		const run = ++this.run;
		let failure: { readonly error: unknown } | undefined;
		let result: unknown;
		try {
			result = await this.options.run();
		} catch (error) {
			failure = { error };
		}
		if (this._store.isDisposed || run !== this.run) {
			return;
		}
		if (failure) {
			this.message.textContent = this.options.errorLabel?.(failure.error) ?? errorText(failure.error);
			this.dispatch('reject');
			this.settleAfter(VOLT_ASYNC_BUTTON_ERROR_MS);
		} else if (result === false) {
			this.dispatch('cancel');
		} else {
			this.message.textContent = '';
			this.dispatch('resolve');
			this.settleAfter(this.options.successMs ?? VOLT_ASYNC_BUTTON_SUCCESS_MS);
		}
	}

	/**
	 * Shows work the button did not start (its owner reports progress from elsewhere): the spinner
	 * while `busy`, then rest with no check. A run started by a tap is left alone.
	 */
	setExternalBusy(busy: boolean): void {
		if (busy && this._state === 'idle') {
			this.run++;
			this.dispatch('start');
		} else if (!busy && this._state === 'busy') {
			this.run++;
			this.dispatch('cancel');
		}
	}

	private dispatch(event: VoltAsyncButtonEvent): boolean {
		const next = nextVoltAsyncButtonState(this._state, event);
		if (next === this._state) {
			return false;
		}
		this.apply(next);
		return true;
	}

	private apply(state: VoltAsyncButtonState): void {
		const el = this.element;
		const from = this._state;
		this._state = state;
		this.clearTimer();
		if (state !== 'idle') {
			this.lockWidth();
			el.classList.toggle('reduced-motion', prefersReducedMotion(el));
		}
		el.classList.toggle('is-busy', state === 'busy');
		el.classList.toggle('is-success', state === 'success');
		el.classList.toggle('is-error', state === 'error');
		// Not `disabled`: a disabled button drops focus, and the page would scroll to find it again.
		if (state === 'busy' || state === 'success') {
			el.setAttribute('aria-busy', String(state === 'busy'));
			el.setAttribute('aria-disabled', 'true');
		} else {
			el.removeAttribute('aria-busy');
			el.removeAttribute('aria-disabled');
		}
		this.status.setAttribute('aria-label', state === 'busy' ? this.options.busyLabel ?? '' : state === 'success' ? this.options.successLabel ?? '' : '');
		if (state === 'idle') {
			this.message.textContent = '';
			this.unlockWidth();
		}
		this._onDidChangeState.fire(state);
		if (from === 'success' && state === 'idle') {
			this._onDidSucceed.fire();
		}
	}

	private settleAfter(ms: number): void {
		this.clearTimer();
		this.timer = getWindow(this.element).setTimeout(() => {
			this.timer = undefined;
			this.dispatch('settle');
		}, ms);
	}

	private clearTimer(): void {
		if (this.timer !== undefined) {
			getWindow(this.element).clearTimeout(this.timer);
			this.timer = undefined;
		}
	}

	/** The button keeps the width it had at the tap, whatever its label becomes while it works. */
	private lockWidth(): void {
		if (this.lockedWidth) {
			return;
		}
		const width = this.element.offsetWidth;
		if (width > 0) {
			this.lockedWidth = true;
			this.element.style.width = `${width}px`;
			this.element.style.flexShrink = '0';
		}
	}

	private unlockWidth(): void {
		if (this.lockedWidth) {
			this.lockedWidth = false;
			this.element.style.width = '';
			this.element.style.flexShrink = '';
		}
	}
}

function errorText(error: unknown): string {
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	// One line: the button has no room for a stack or a second sentence.
	return message.split('\n')[0].trim();
}

function prefersReducedMotion(el: HTMLElement): boolean {
	const viewport = getVoltViewport();
	if (viewport?.state.reducedMotion) {
		return true;
	}
	return !!el.closest('.monaco-reduce-motion') || !!getWindow(el).matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
