/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The desktop's app icon badge, for Volt in a browser: chats that finished out of sight are
// counted on the installed app's icon (where the browser has `setAppBadge`), in the tab's title
// and on its icon.

import { mainWindow } from '../../../../../base/browser/window.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { AGENT_BADGE_SETTING } from '../../common/agentThreadAttention.js';
import { IAgentThreadAttentionService } from '../attention/agentThreadAttention.js';

const TITLE_COUNT = /^\(\d+\+?\) /;

/** The number as a badge shows it. */
export function badgeText(count: number): string {
	return count > 99 ? '99+' : String(count);
}

/** `title` with the count in front ("(2) Chat - Volt"), or without one for nothing unread. */
export function badgeTitle(title: string, count: number): string {
	const plain = title.replace(TITLE_COUNT, '');
	return count > 0 ? `(${badgeText(count)}) ${plain}` : plain;
}

/** Draws `icon` with the count in a red dot at its corner; a data URL for the tab's icon. */
export function drawBadgedIcon(doc: Document, icon: CanvasImageSource | undefined, count: number, size = 64): string {
	const canvas = doc.createElement('canvas');
	canvas.width = canvas.height = size;
	const context = canvas.getContext('2d');
	if (!context) {
		return '';
	}
	if (icon) {
		context.drawImage(icon, 0, 0, size, size);
	}
	const text = count > 9 ? '9+' : String(count);
	const radius = size * 0.3;
	const x = size - radius, y = radius;
	context.beginPath();
	context.arc(x, y, radius, 0, Math.PI * 2);
	context.fillStyle = '#e5484d';
	context.fill();
	context.fillStyle = '#ffffff';
	context.font = `600 ${Math.round(radius * (text.length > 1 ? 1.1 : 1.4))}px system-ui, -apple-system, sans-serif`;
	context.textAlign = 'center';
	context.textBaseline = 'middle';
	context.fillText(text, x, y + size * 0.02);
	return canvas.toDataURL('image/png');
}

class WebBadgeContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.voltWebBadge';

	private sent: number | undefined;
	private count = 0;
	private iconLink: HTMLLinkElement | undefined;
	private iconHref: string | undefined;
	private iconImage: Promise<HTMLImageElement | undefined> | undefined;

	constructor(
		@IAgentThreadAttentionService private readonly attention: IAgentThreadAttentionService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super();
		const page = mainWindow.document;
		// The workbench writes the title whenever the chat or the folder changes: the count goes back in front.
		const observer = new MutationObserver(() => this.applyTitle());
		observer.observe(page.head, { childList: true, subtree: true, characterData: true });
		this._register(toDisposable(() => {
			observer.disconnect();
			this.count = 0;
			this.applyTitle();
			this.applyIcon();
		}));

		this.sync();
		this._register(this.attention.onDidChange(() => this.sync()));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AGENT_BADGE_SETTING)) {
				this.sync();
			}
		}));
	}

	private sync(): void {
		const count = this.configurationService.getValue<boolean>(AGENT_BADGE_SETTING) !== false ? this.attention.unreadCount : 0;
		if (count === this.sent) {
			return;
		}
		this.sent = this.count = count;
		const badge = mainWindow.navigator as unknown as { setAppBadge?(count?: number): Promise<void>; clearAppBadge?(): Promise<void> };
		if (typeof badge.setAppBadge === 'function') {
			void (count ? badge.setAppBadge(count) : badge.clearAppBadge?.() ?? badge.setAppBadge(0))?.catch(() => undefined);
		}
		this.applyTitle();
		this.applyIcon();
	}

	private applyTitle(): void {
		const page = mainWindow.document;
		const next = badgeTitle(page.title, this.count);
		if (next !== page.title) {
			page.title = next;
		}
	}

	private applyIcon(): void {
		const page = mainWindow.document;
		this.iconLink ??= page.querySelector<HTMLLinkElement>('link[rel~="icon"]') ?? undefined;
		const link = this.iconLink;
		if (!link) {
			return;
		}
		this.iconHref ??= link.href;
		const count = this.count;
		if (!count) {
			link.href = this.iconHref;
			return;
		}
		this.iconImage ??= new Promise<HTMLImageElement | undefined>(resolve => {
			const image = new Image();
			image.onload = () => resolve(image);
			image.onerror = () => resolve(undefined);
			image.src = this.iconHref!;
		});
		void this.iconImage.then(image => {
			// The count may have moved on while the icon loaded.
			if (this.count === count && !this._store.isDisposed) {
				const href = drawBadgedIcon(page, image, count);
				if (href) {
					link.type = 'image/png';
					link.href = href;
				}
			}
		});
	}
}

registerWorkbenchContribution2(WebBadgeContribution.ID, WebBadgeContribution, WorkbenchPhase.AfterRestored);
