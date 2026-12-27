/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The first script of every page Volt's motion server serves (a classic script, so it runs before the
// page's own). While a page is rendered it owns the clock: a page that has no `film`, only
// requestAnimationFrame, CSS animations or timers, is stepped frame by frame all the same.
(() => {
	const query = new URLSearchParams(location.search);
	const rendering = query.get('volt') === 'render';
	const kit = new URL('.', document.currentScript.src).href;
	const errors = [];
	const note = text => { if (errors.length < 20) { errors.push(String(text).slice(0, 600)); } };
	window.addEventListener('error', event => note(event.error?.stack ?? event.message ?? `Could not load ${event.target?.src ?? event.target?.href ?? 'a file'}`), true);
	window.addEventListener('unhandledrejection', event => note(event.reason?.stack ?? event.reason));

	const real = {
		now: performance.now.bind(performance),
		raf: window.requestAnimationFrame.bind(window),
		timeout: window.setTimeout.bind(window),
	};
	const volt = window.__volt = { rendering, errors, real, time: 0, quick: query.get('quick') === '1' };

	if (rendering) {
		const started = Date.now();
		let frames = new Map();
		let next = 1;
		let clock = 0;
		performance.now = () => clock * 1000;
		Date.now = () => started + clock * 1000;
		window.requestAnimationFrame = callback => {
			frames.set(next, callback);
			return next++;
		};
		window.cancelAnimationFrame = id => frames.delete(id);
		let state = 0x9e3779b9;
		Math.random = () => {
			state = (state + 0x6d2b79f5) | 0;
			let x = Math.imul(state ^ (state >>> 15), 1 | state);
			x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
			return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
		};
		/** Moves the page's clock to t: frames asked for run, and CSS and Web Animations are put there. */
		volt.step = t => {
			clock = volt.time = t;
			const due = frames;
			frames = new Map();
			for (const callback of due.values()) {
				try { callback(t * 1000); } catch (error) { note(error.stack ?? error); }
			}
			for (const animation of document.getAnimations?.() ?? []) {
				try {
					animation.pause();
					animation.currentTime = t * 1000;
				} catch { /* scroll-driven ones have no time */ }
			}
			for (const video of document.querySelectorAll('video')) {
				video.pause();
				if (Number.isFinite(video.duration) && video.duration) { video.currentTime = video.loop ? t % video.duration : Math.min(t, video.duration); }
			}
		};
	}

	const settled = async () => {
		if (document.readyState !== 'complete') {
			await new Promise(resolve => window.addEventListener('load', resolve, { once: true }));
		}
		await document.fonts?.ready;
		// A module that makes its layers first declares its film late: it is waited for as long as it works.
		const until = real.now() + (query.get('film') === '1' ? 80000 : 1000);
		// Tracing says it is alive as it goes; a slow scene is not a broken one.
		let last = volt.alive, limit = until;
		while (!window.film && !errors.length && real.now() < limit) {
			if (volt.alive !== last) { last = volt.alive; limit = Math.max(limit, real.now() + 60000); }
			await new Promise(resolve => real.timeout(resolve, 15));
		}
		await window.film?.ready;
		await document.fonts?.ready;
	};
	volt.ready = settled;

	if (!rendering && query.get('bare') !== '1') {
		window.addEventListener('volt-film', () => {
			void settled().then(() => import(`${kit}player.js`)).then(player => player.mount(window.film));
		}, { once: true });
	}
})();
