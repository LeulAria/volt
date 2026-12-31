/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationError } from '../../../../../base/common/errors.js';
import { Schemas } from '../../../../../base/common/network.js';
import { isMacintosh, isWindows } from '../../../../../base/common/platform.js';
import { basename, dirname, joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { localize } from '../../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProgressService, ProgressLocation } from '../../../../../platform/progress/common/progress.js';
import { IVoltMotionPage, IVoltMotionService } from '../../../../../platform/voltMotion/common/voltMotion.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService } from '../../../../services/extensions/common/extensions.js';
import { buildDeckPptx, IDeckSlidePicture } from '../../common/deckPptx.js';
import { VoltBrowserEditorInput } from '../preview/browserEditorInput.js';
import { openInAgentTools, openInChatTools } from '../workspace/agentSurfaceHost.js';

/** `(file: URI, sessionId?: string, title?: string) => boolean`: the page runs in a browser tab beside the chat. False when the file is gone. */
export const PLAY_PAGE_COMMAND_ID = 'volt.page.play';
/** `(file: URI) => URI | undefined`: a deck saved as a PowerPoint file where the user says; its path, or undefined when cancelled. */
export const EXPORT_DECK_POWERPOINT_COMMAND_ID = 'volt.page.exportPowerPoint';

/** A deck longer than this is cut off: a slide is rendered one at a time. */
const MAX_SLIDES = 200;

export function isPagePath(path: string): boolean {
	return /\.html?$/i.test(path);
}

/** The page on Volt's local film server, which hands it its own folder and the motion kit; undefined where there is none (a browser window, or Motion turned off). */
async function motionPage(accessor: ServicesAccessor, file: URI): Promise<{ readonly motion: IVoltMotionService; readonly page: IVoltMotionPage } | undefined> {
	const motion = accessor.getIfExists(IVoltMotionService);
	const extensions = accessor.get(IExtensionService);
	if (!motion || file.scheme !== Schemas.file) {
		return undefined;
	}
	const extension = await extensions.getExtension('volt.motion');
	return extension ? { motion, page: { file: file.fsPath, kit: joinPath(extension.extensionLocation, 'dist').fsPath } } : undefined;
}

CommandsRegistry.registerCommand(PLAY_PAGE_COMMAND_ID, async (accessor, file: URI, sessionId?: string, title?: string): Promise<boolean> => {
	const fileService = accessor.get(IFileService);
	const editorService = accessor.get(IEditorService);
	const instantiationService = accessor.get(IInstantiationService);
	const commandService = accessor.get(ICommandService);
	const served = await motionPage(accessor, file).catch(() => undefined);
	if (!URI.isUri(file) || !await fileService.exists(file).catch(() => false)) {
		return false;
	}
	const address = served && await served.motion.address(served.page).catch(() => undefined);
	if (!address) {
		await commandService.executeCommand('volt.explorer.openInBrowser', file);
		return true;
	}
	let input = editorService.editors.find((editor): editor is VoltBrowserEditorInput => editor instanceof VoltBrowserEditorInput && editor.url.split(/[?#]/)[0] === address);
	if (!input) {
		input = instantiationService.createInstance(VoltBrowserEditorInput, VoltBrowserEditorInput.getNewEditorUri());
		input.url = address;
		input.setTitle(title ?? basename(file));
	}
	const options = { pinned: true };
	await ((sessionId ? openInChatTools(input, sessionId, options) : undefined) ?? openInAgentTools(input, sessionId, options) ?? editorService.openEditor(input, options));
	return true;
}, 'internal');

/** The deck's `<title>` as a file name, else its file's (or, for an exported site's `index.html`, its folder's). */
function deckName(file: URI, html: string): string {
	const title = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html)?.[1]
		?.replace(/&amp;/g, '&').replace(/&[a-z]+;|&#\d+;/gi, ' ').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
	if (title) {
		return title;
	}
	const name = basename(file).replace(/\.html?$/i, '');
	return name === 'index' ? basename(dirname(file)) : name;
}

CommandsRegistry.registerCommand(EXPORT_DECK_POWERPOINT_COMMAND_ID, async (accessor, file: URI): Promise<URI | undefined> => {
	const fileService = accessor.get(IFileService);
	const fileDialogService = accessor.get(IFileDialogService);
	const progressService = accessor.get(IProgressService);
	const notificationService = accessor.get(INotificationService);
	const openerService = accessor.get(IOpenerService);
	const commandService = accessor.get(ICommandService);
	const scratch = joinPath(accessor.get(IWorkbenchEnvironmentService).cacheHome, 'volt-deck-export', generateUuid());
	const served = URI.isUri(file) ? await motionPage(accessor, file).catch(() => undefined) : undefined;
	if (!served) {
		notificationService.info(localize('voltDeck.noRenderer', "Exporting a deck needs the Volt desktop app with Motion and 3D turned on."));
		return undefined;
	}
	const html = (await fileService.readFile(file)).value.toString();
	const target = await fileDialogService.showSaveDialog({
		title: localize('voltDeck.saveTitle', "Export as PowerPoint"),
		defaultUri: joinPath(dirname(file), `${deckName(file, html)}.pptx`),
		filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
	});
	if (!target) {
		return undefined;
	}
	let cancelled = false;
	// A site Volt exported (motion_render site) carries its own copy of the kit's runtime, which runs
	// beside the renderer's and stalls the page. A copy without it renders as the deck itself does,
	// in the same folder so its pictures and fonts still load; it is removed after.
	const exported = /^(\s*<!doctype[^>]*>\s*<html[^>]*>\s*<head[^>]*>)<script src="\.\/volt-kit\/kit\/runtime\.js"><\/script><script type="importmap">[^<]*<\/script>/i.exec(html);
	const renderCopy = exported ? joinPath(dirname(file), `volt-render-${generateUuid()}.html`) : undefined;
	if (renderCopy && exported) {
		await fileService.writeFile(renderCopy, VSBuffer.fromString(exported[1] + html.slice(exported[0].length)));
	}
	const page: IVoltMotionPage = renderCopy ? { ...served.page, file: renderCopy.fsPath } : served.page;
	try {
		await progressService.withProgress({
			location: ProgressLocation.Notification,
			title: localize('voltDeck.exporting', "Exporting {0} as PowerPoint", basename(target)),
			cancellable: true,
		}, async progress => {
			const slides: IDeckSlidePicture[] = [];
			let size = { width: 1920, height: 1080 };
			// A deck is a film with one second per slide: each slide is the middle of its second.
			for (let index = 0, total = 1; index < total; index++) {
				if (cancelled) {
					throw new CancellationError();
				}
				progress.report({ message: total > 1 ? localize('voltDeck.slide', "Slide {0} of {1}", index + 1, total) : undefined, increment: total > 1 ? 100 / total : undefined });
				const out = joinPath(scratch, `${String(index + 1).padStart(3, '0')}.png`);
				const result = await served.motion.run(generateUuid(), page, { kind: 'image', at: index + 0.5, scale: 1, out: out.fsPath });
				if (index === 0) {
					if (!result.about.pages) {
						throw new Error(localize('voltDeck.notDeck', "{0} is not a deck. Only slide decks (reveal.js pages) export as PowerPoint.", basename(file)));
					}
					total = Math.min(result.about.pages, MAX_SLIDES);
					size = { width: result.about.width, height: result.about.height };
				}
				slides.push({ png: (await fileService.readFile(URI.file(result.file?.path ?? out.fsPath))).value.buffer });
			}
			await fileService.writeFile(target, VSBuffer.wrap(buildDeckPptx({ title: deckName(file, html), ...size, slides })));
		}, () => cancelled = true);
	} catch (err) {
		if (!(err instanceof CancellationError)) {
			notificationService.error(localize('voltDeck.failed', "Could not export the deck: {0}", err instanceof Error ? err.message : String(err)));
		}
		return undefined;
	} finally {
		await fileService.del(scratch, { recursive: true }).catch(() => undefined);
		if (renderCopy) {
			await fileService.del(renderCopy).catch(() => undefined);
		}
	}
	notificationService.prompt(Severity.Info, localize('voltDeck.done', "Saved {0}. Its slides are pictures of the deck, so they look the same in PowerPoint and Keynote.", basename(target)), [
		{ label: localize('voltDeck.open', "Open"), run: () => void openerService.open(target, { openExternal: true }) },
		{ label: isMacintosh ? localize('voltDeck.revealMac', "Reveal in Finder") : isWindows ? localize('voltDeck.revealWindows', "Reveal in File Explorer") : localize('voltDeck.revealLinux', "Open Containing Folder"), run: () => void commandService.executeCommand('revealFileInOS', target) },
	]);
	return target;
}, 'internal');
